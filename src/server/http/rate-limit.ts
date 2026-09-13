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
 * The map is bounded by a sweep on write, so a flood of distinct keys cannot
 * grow it without limit.
 */

type Window = { count: number; resetAt: number };

const windows = new Map<string, Window>();

/** Cap on tracked keys; beyond this the oldest windows are dropped. */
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

/** Auth ceremonies: tight, because these are the credential-guessing surface. */
export const AUTH_RATE_LIMIT: RateLimitRule = { limit: 20, windowMs: 60_000 };

/**
 * Failed password sign-ins for ONE username, on top of the per-address rule.
 *
 * Ten in fifteen minutes is far above a person mistyping and far below anything
 * useful for guessing, and the key is the name rather than the address so a
 * distributed attempt gains nothing by rotating addresses. Only failures are
 * recorded (the login route peeks before verifying), so signing in from several
 * devices never spends the budget.
 */
export const PASSWORD_LOGIN_RATE_LIMIT: RateLimitRule = {
  limit: 10,
  windowMs: 15 * 60_000,
};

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

function sweep(now: number): void {
  for (const [key, window] of windows) {
    if (window.resetAt <= now) windows.delete(key);
  }

  if (windows.size <= MAX_TRACKED_KEYS) return;

  // Still over budget after dropping expired windows: shed the oldest.
  const excess = windows.size - MAX_TRACKED_KEYS;
  const oldest = [...windows.entries()]
    .sort((a, b) => a[1].resetAt - b[1].resetAt)
    .slice(0, excess);
  for (const [key] of oldest) windows.delete(key);
}

export function checkRateLimit(key: string, rule: RateLimitRule): RateLimitResult {
  const now = Date.now();
  const existing = windows.get(key);

  if (!existing || existing.resetAt <= now) {
    sweep(now);
    windows.set(key, { count: 1, resetAt: now + rule.windowMs });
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

/**
 * Reports a key's window WITHOUT counting against it.
 *
 * For limits that count failures rather than attempts: the caller peeks before
 * doing the expensive, possibly-successful work, and calls `checkRateLimit`
 * only when that work failed. Counting the attempt up front would make ten
 * successful sign-ins lock the account they succeeded on.
 */
export function peekRateLimit(key: string, rule: RateLimitRule): RateLimitResult {
  const now = Date.now();
  const existing = windows.get(key);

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

/**
 * The client address, or null when no hop can be trusted.
 *
 * `hops` is passed in rather than read from `env` here: this module is part of
 * the hermetic unit project, which has no setup file, so a module-scope `env`
 * read would make the limiter unloadable in the gate that runs on every commit.
 * The caller resolves the configuration.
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
function trustedClientIp(request: Request, hops: number): string | null {
  // Nothing trusted in front: every forwarding header is attacker-controlled,
  // and the socket address is not reachable from a Request. Refusing to guess
  // is the honest answer.
  if (hops === 0) return null;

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
    if (candidate !== undefined && isIP(candidate) !== 0) return candidate;

    return null;
  }

  // Overwriting proxies set this instead of appending, so there is exactly one
  // value and no hop arithmetic to do.
  const real = request.headers.get("x-real-ip")?.trim();
  if (real !== undefined && real.length > 0 && isIP(real) !== 0) return real;

  return null;
}

/**
 * Client identity for rate-limiting purposes.
 *
 * Callers that cannot be identified share a single bucket. That is coarse —
 * one such caller can exhaust the window for all of them — but it fails
 * closed, and the alternative is a per-request bucket that limits nothing.
 */
export function clientKey(request: Request, scope: string, hops: number): string {
  return `${scope}:${trustedClientIp(request, hops) ?? "unknown"}`;
}

/** Test-only: drops all windows so cases cannot leak into each other. */
export function resetRateLimits(): void {
  windows.clear();
}
