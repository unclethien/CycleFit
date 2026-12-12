import "server-only";
import { isIP } from "node:net";

/**
 * In-process fixed-window rate limiter (ARCHITECTURE.md "Auth": public-domain
 * deployment, rate limiting in MVP, no Redis).
 *
 * Deliberately not distributed. CycleFit runs as one container for one user;
 * a shared store would add an operational dependency to defend against a
 * threat (multi-instance coordination) that this deployment does not have.
 * The purpose is to blunt credential-stuffing and accidental request storms
 * against a publicly-reachable origin, not to be a precise quota system.
 *
 * Windows live in two maps, each bounded when a key is added so a flood of
 * distinct keys cannot grow it without limit. Client-address buckets go in one
 * (`checkRateLimit`); counters that belong to a user or to the whole instance
 * go in the other (`checkQuota`). Anyone can make up a new address, so address
 * churn is expected to fill its map and shed the oldest windows; kept apart, it
 * can never shed a user's AI budget or the instance-wide sign-in ceiling.
 */

type Window = { count: number; resetAt: number };

/** Windows keyed by client address (`clientKey`). */
const windows = new Map<string, Window>();

/** Windows keyed by a user or by the instance, never by a client address. */
const quotaWindows = new Map<string, Window>();

/** Cap on tracked keys per map; beyond this the oldest-inserted windows are dropped. */
const MAX_TRACKED_KEYS = 10_000;

export type RateLimitResult = {
  ok: boolean;
  /** Seconds until the window resets — surfaced as `Retry-After`. */
  retryAfterSeconds: number;
  remaining: number;
};

export type RateLimitRule = {
  /** Max requests allowed inside one window. */
  limit: number;
  windowMs: number;
};

/**
 * Auth ceremonies, per client address.
 *
 * Twenty a minute is several times what a person signing in produces, even
 * with a few mistyped passwords and a passkey retry, and far below a guessing
 * run.
 */
export const AUTH_RATE_LIMIT: RateLimitRule = { limit: 20, windowMs: 60_000 };

/**
 * FAILED password sign-ins across EVERY address, on top of the per-address rule.
 *
 * The per-address rule cannot see a flood spread over many addresses (or over
 * a /64 an attacker owns), and each attempt costs a memory-hard hash. This is
 * the ceiling on guessing for the whole instance: far above the mistakes of the
 * one person who signs in here, below what the hash gate could serve anyway.
 * Only failures count, so a correct sign-in never spends from it. The login
 * route checks it before the password is verified, so while it is full every
 * sign-in is refused, the owner's correct password included, until the window
 * ends.
 */
export const LOGIN_GLOBAL_RATE_LIMIT: RateLimitRule = { limit: 300, windowMs: 60_000 };

/**
 * Failed password sign-ins for one account from one client bucket.
 *
 * The first few failures are free, so mistyping a password never delays
 * anything; after that each failure doubles the wait, up to a cap. The key is
 * the account AND the client, so someone guessing a name from their own
 * address slows only themselves: the owner, on another network, is never
 * locked out of their own account. A success clears the count.
 */
export const LOGIN_FAILURE_POLICY = {
  freeFailures: 5,
  baseDelayMs: 5_000,
  maxDelayMs: 15 * 60_000,
  /** A quiet spell this long forgets earlier failures. */
  forgetAfterMs: 15 * 60_000,
} as const;

/** Ordinary mutations: loose enough that fast set logging never trips it. */
export const MUTATION_RATE_LIMIT: RateLimitRule = { limit: 120, windowMs: 60_000 };

/**
 * Semantic search. Tighter than a mutation despite being a read, because each
 * request costs an embedding call to an external endpoint that measures ~10
 * texts/second — the limit protects that dependency, not this process.
 */
export const SEMANTIC_SEARCH_RATE_LIMIT: RateLimitRule = {
  limit: 30,
  windowMs: 60_000,
};

/**
 * Pre-authentication and read endpoints that touch the database or the
 * session store before a person has proved anything: health, registration
 * mode, the stats reads. Loose, because the legitimate callers are a browser
 * and a health probe.
 */
export const PUBLIC_READ_RATE_LIMIT: RateLimitRule = { limit: 240, windowMs: 60_000 };

/**
 * The offline queue's single write endpoint. A drain after a long offline
 * session is a burst of one request per queued operation, so this sits well
 * above any real session. A refusal is a 429, which the sync engine already
 * retries rather than parking the work.
 */
export const OPERATIONS_RATE_LIMIT: RateLimitRule = { limit: 1_200, windowMs: 60_000 };

/** The offline snapshot read: one per refresh, so a handful a minute at most. */
export const SNAPSHOT_RATE_LIMIT: RateLimitRule = { limit: 240, windowMs: 60_000 };

/**
 * How many of the oldest windows are shed at once when the map is full, so the
 * work of making room is spread over many inserts instead of repeated on each.
 */
const EVICTION_BATCH = 500;

/**
 * Makes room for one more key.
 *
 * Does nothing until the map is full. Then expired windows go first, and if
 * the map is still full the oldest-inserted ones are shed, a batch at a time, in
 * Map order: no sort, so a flood of distinct keys costs a pass over the map once
 * per batch rather than a sort per request. A key's window is re-inserted at the
 * end when it restarts (`spend`), so insertion order follows window start.
 */
function makeRoom(store: Map<string, Window>, now: number): void {
  if (store.size < MAX_TRACKED_KEYS) return;

  for (const [key, window] of store) {
    if (window.resetAt <= now) store.delete(key);
  }

  if (store.size < MAX_TRACKED_KEYS) return;

  const target = MAX_TRACKED_KEYS - EVICTION_BATCH;
  for (const key of store.keys()) {
    if (store.size <= target) break;
    store.delete(key);
  }
}

function spend(
  store: Map<string, Window>,
  key: string,
  rule: RateLimitRule,
): RateLimitResult {
  const now = Date.now();
  const existing = store.get(key);

  if (!existing || existing.resetAt <= now) {
    makeRoom(store, now);
    // Deleted first so a restarted window moves to the end of the insertion
    // order instead of keeping the place its expired one had.
    store.delete(key);
    store.set(key, { count: 1, resetAt: now + rule.windowMs });
    return { ok: true, retryAfterSeconds: 0, remaining: rule.limit - 1 };
  }

  existing.count += 1;
  const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));

  if (existing.count > rule.limit) {
    return { ok: false, retryAfterSeconds, remaining: 0 };
  }

  return {
    ok: true,
    retryAfterSeconds,
    remaining: rule.limit - existing.count,
  };
}

function peek(
  store: Map<string, Window>,
  key: string,
  rule: RateLimitRule,
): RateLimitResult {
  const now = Date.now();
  const existing = store.get(key);

  if (!existing || existing.resetAt <= now) {
    return { ok: true, retryAfterSeconds: 0, remaining: rule.limit };
  }

  const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));

  if (existing.count >= rule.limit) {
    return { ok: false, retryAfterSeconds, remaining: 0 };
  }

  return {
    ok: true,
    retryAfterSeconds,
    remaining: rule.limit - existing.count,
  };
}

/** Counts one request against a client-address key (`clientKey`). */
export function checkRateLimit(key: string, rule: RateLimitRule): RateLimitResult {
  return spend(windows, key, rule);
}

/**
 * Reports a client-address key's window WITHOUT counting against it.
 *
 * For limits that count failures rather than attempts: the caller peeks before
 * doing the expensive, possibly-successful work, and counts only when that work
 * failed. Counting the attempt up front would make ten successful sign-ins lock
 * the account they succeeded on.
 */
export function peekRateLimit(key: string, rule: RateLimitRule): RateLimitResult {
  return peek(windows, key, rule);
}

/**
 * Counts one request against a key that names a user or the instance, never a
 * client address: an AI budget, the instance-wide sign-in ceiling.
 *
 * A separate function rather than a guess from the key's text, so which map a
 * counter lives in is decided where it is spent and cannot drift with a rename.
 */
export function checkQuota(key: string, rule: RateLimitRule): RateLimitResult {
  return spend(quotaWindows, key, rule);
}

/** `peekRateLimit` for the keys `checkQuota` counts. */
export function peekQuota(key: string, rule: RateLimitRule): RateLimitResult {
  return peek(quotaWindows, key, rule);
}

/**
 * The eight 16-bit groups of an IPv6 address, or null when it does not parse.
 *
 * Hand-rolled because the textual forms differ — `::` compression, a zone id,
 * an embedded dotted IPv4 tail — and the limiter needs the numeric prefix, not
 * a string that happens to differ between spellings of one address.
 */
function ipv6Groups(address: string): number[] | null {
  let text = address.split("%")[0] ?? "";

  const tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail?.[1] !== undefined && tail[2] !== undefined) {
    const octets = tail[2].split(".").map(Number);
    if (octets.some((octet) => !Number.isInteger(octet) || octet > 255)) return null;
    const high = ((octets[0] ?? 0) << 8) | (octets[1] ?? 0);
    const low = ((octets[2] ?? 0) << 8) | (octets[3] ?? 0);
    text = `${tail[1]}${high.toString(16)}:${low.toString(16)}`;
  }

  const halves = text.split("::");
  if (halves.length > 2) return null;

  const read = (part: string | undefined): number[] =>
    part === undefined || part === ""
      ? []
      : part.split(":").map((g) => parseInt(g, 16));

  const head = read(halves[0]);
  const rest = read(halves[1]);
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;

  const groups = [
    ...head,
    ...new Array<number>(halves.length === 2 ? missing : 0).fill(0),
    ...rest,
  ];
  return groups.length === 8 &&
    groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff)
    ? groups
    : null;
}

/**
 * The rate-limit identity of an address.
 *
 * An IPv4 address is its own bucket. An IPv6 customer is handed a whole /64 at
 * the least, so keying on the full address lets one machine mint a fresh bucket
 * per request; the first 64 bits are the unit that actually identifies a
 * subscriber. An IPv4-mapped IPv6 address is the IPv4 address it wraps.
 */
export function addressBucket(address: string): string {
  if (isIP(address) !== 6) return address;

  const groups = ipv6Groups(address);
  if (groups === null) return address;

  const mapped = groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
  if (mapped) {
    const [g6 = 0, g7 = 0] = groups.slice(6);
    return `${g6 >> 8}.${g6 & 0xff}.${g7 >> 8}.${g7 & 0xff}`;
  }

  return `${groups
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(":")}::/64`;
}

/**
 * The client address, or null when no hop can be trusted.
 *
 * `hops` and `trustCfConnectingIp` are passed in rather than read from `env`
 * here: this module is part of the hermetic unit project, which has no setup
 * file, so a module-scope `env` read would make the limiter unloadable in the
 * gate that runs on every commit. The caller resolves the configuration.
 *
 * Counting from the RIGHT is the whole point. An appending proxy adds the
 * address it saw to the end of `X-Forwarded-For`, so with `TRUSTED_PROXY_HOPS`
 * proxies in front, the client sits that many places from the end and
 * everything to its left is caller-supplied. Taking the LEFTMOST hop — the
 * obvious reading, and what this did before — hands the attacker the key: they
 * send `X-Forwarded-For: <anything>` and the proxy appends their real address
 * after it, so a fresh bucket is one header away and the limit stops existing.
 *
 * A caller can prepend as many hops as they like but cannot append any, which
 * is why the right-hand end is the trustworthy one.
 */
function trustedClientIp(
  request: Request,
  hops: number,
  trustCfConnectingIp: boolean,
): string | null {
  // Nothing trusted in front: every forwarding header is attacker-controlled,
  // and the socket address is not reachable from a Request. Refusing to guess
  // is the honest answer.
  if (hops === 0) return null;

  // Cloudflare writes this itself, overwriting anything the caller sent, and a
  // proxy chain behind it passes it on untouched, so it is the one client
  // address that needs no hop arithmetic. Believing it is opt-in because it is
  // only as trustworthy as the path: a caller who reaches the origin without
  // going through Cloudflare (a LAN host, say) can send any value. Leaving it
  // out does not close that path on its own, since such a caller can forge the
  // headers below just as well; only keeping them off the port does.
  if (trustCfConnectingIp) {
    const cloudflare = request.headers.get("cf-connecting-ip")?.trim();
    if (cloudflare !== undefined && cloudflare.length > 0 && isIP(cloudflare) !== 0) {
      return addressBucket(cloudflare);
    }
  }

  const parts = (request.headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  // A present-but-empty header is not a chain, so it falls through to the
  // overwriting-proxy header below rather than bucketing the caller as unknown.
  if (parts.length > 0) {
    // Fewer hops than configured means the request did not arrive through the
    // expected chain. Reaching further left would read a caller-supplied value.
    const candidate = parts[parts.length - hops];
    if (candidate !== undefined && isIP(candidate) !== 0)
      return addressBucket(candidate);

    return null;
  }

  // Overwriting proxies set this instead of appending, so there is exactly one
  // value and no hop arithmetic to do.
  const real = request.headers.get("x-real-ip")?.trim();
  if (real !== undefined && real.length > 0 && isIP(real) !== 0) {
    return addressBucket(real);
  }

  return null;
}

/**
 * Client identity for rate-limiting purposes.
 *
 * Callers that cannot be identified share a single bucket. That is coarse —
 * one such caller can exhaust the window for all of them — but it fails
 * closed, and the alternative is a per-request bucket that limits nothing.
 */
export function clientKey(
  request: Request,
  scope: string,
  hops: number,
  trustCfConnectingIp: boolean,
): string {
  const address = trustedClientIp(request, hops, trustCfConnectingIp);
  return `${scope}:${address ?? UNIDENTIFIED_CLIENT}`;
}

const UNIDENTIFIED_CLIENT = "unknown";

/** How much larger the shared bucket of unidentified callers is. */
const UNIDENTIFIED_BUDGET_FACTOR = 5;

/**
 * The rule that applies to a key.
 *
 * Callers with no usable address all share one bucket, and the only real user
 * must not be locked out because a header went missing somewhere on the path
 * (a LAN address, a proxy that stopped forwarding). So that shared bucket gets
 * a larger budget. What holds the line for it are the instance-wide sign-in
 * ceiling and the hash gate, which do not depend on an address, and the
 * per-account sign-in delay, which is keyed by account and client bucket and so
 * is one delay per account shared by every unidentified caller.
 */
export function ruleForKey(key: string, rule: RateLimitRule): RateLimitRule {
  return key.endsWith(`:${UNIDENTIFIED_CLIENT}`)
    ? { ...rule, limit: rule.limit * UNIDENTIFIED_BUDGET_FACTOR }
    : rule;
}

type Failures = { count: number; lastAt: number };

const failures = new Map<string, Failures>();

/**
 * How long a key must wait, in milliseconds, before its next attempt is looked
 * at. Zero while the free failures last.
 */
export function failureDelayMs(key: string, now: number = Date.now()): number {
  const entry = failures.get(key);
  if (!entry) return 0;

  const policy = LOGIN_FAILURE_POLICY;
  if (now - entry.lastAt >= policy.forgetAfterMs) {
    failures.delete(key);
    return 0;
  }

  const over = entry.count - policy.freeFailures;
  if (over <= 0) return 0;

  const delay = Math.min(policy.baseDelayMs * 2 ** (over - 1), policy.maxDelayMs);
  return Math.max(0, entry.lastAt + delay - now);
}

/** Records a failed attempt against a key. */
export function recordFailure(key: string, now: number = Date.now()): void {
  const entry = failures.get(key);

  if (!entry || now - entry.lastAt >= LOGIN_FAILURE_POLICY.forgetAfterMs) {
    // Bounded like the windows: a flood of distinct names cannot grow it.
    if (failures.size >= MAX_TRACKED_KEYS) {
      for (const [stale, value] of failures) {
        if (now - value.lastAt >= LOGIN_FAILURE_POLICY.forgetAfterMs) {
          failures.delete(stale);
        }
      }
      if (failures.size >= MAX_TRACKED_KEYS) {
        const oldest = failures.keys().next().value;
        if (oldest !== undefined) failures.delete(oldest);
      }
    }
    failures.set(key, { count: 1, lastAt: now });
    return;
  }

  entry.count += 1;
  entry.lastAt = now;
}

/** Forgets a key's failures, after the thing it guards succeeded. */
export function clearFailures(key: string): void {
  failures.delete(key);
}

/** Test-only: drops all windows so cases cannot leak into each other. */
export function resetRateLimits(): void {
  windows.clear();
  quotaWindows.clear();
  failures.clear();
}
