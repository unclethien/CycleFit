import "server-only";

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

/** Ordinary mutations: loose enough that fast set logging never trips it. */
export const MUTATION_RATE_LIMIT: RateLimitRule = { limit: 120, windowMs: 60_000 };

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
 * Client identity for rate-limiting purposes.
 *
 * Behind the documented reverse proxy the socket address is the proxy's, so
 * `x-forwarded-for`'s first hop is the useful value. This is spoofable by a
 * direct caller, which is acceptable: the limiter is abuse-blunting, and
 * TRUENAS_DEPLOYMENT.md's topology puts the proxy in front.
 */
export function clientKey(request: Request, scope: string): string {
  const forwarded = request.headers.get("x-forwarded-for");
  const ip =
    forwarded?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    "unknown";
  return `${scope}:${ip}`;
}

/** Test-only: drops all windows so cases cannot leak into each other. */
export function resetRateLimits(): void {
  windows.clear();
}
