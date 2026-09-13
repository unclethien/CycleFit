---
phase: 2
title: "Password routes and last-method guard"
status: completed
priority: P1
effort: "8h"
dependencies: [1]
---

# Phase 2: Password routes and last-method guard

## Overview

Expose account creation and sign-in with username + password as two Route
Handlers that reuse the session, registration lock, invite consumption and
rate limiter, retire new-account creation through the WebAuthn ceremony,
carry `username` in the session user, and relax the last-passkey guard into a
last-sign-in-method guard.

## Requirements

- Functional: `POST /api/auth/password/register` creates the first user as
  admin without an invite and later users only with a valid invite, sets the
  password in the same transaction, and starts a session.
  `POST /api/auth/password/login` starts a session for a correct
  username + password and answers one generic 401 otherwise. WebAuthn
  `registration` kind requires a session and only adds a passkey. Passkey
  removal is refused only when it is the last passkey and no password exists.
  Setting or changing the password from a signed-in session works through
  `PUT /api/settings/password`.
- Non-functional: guard order rate limit → auth → parse as in every other
  route; per-username failure limit 10 per 15 minutes in addition to the
  per-IP `AUTH_RATE_LIMIT`; the per-username check runs before the scrypt so
  a locked name costs nothing; failed logins never distinguish unknown user
  from wrong password in status, body or timing; body size stays under the
  existing `MAX_JSON_BODY_BYTES`.

## Architecture

- `src/server/auth/register-account.ts` — extract the transactional core from
  `verifyRegistration` in `webauthn.ts`: `createAccount(tx, { username, displayName, inviteId? })`
  runs after `pg_advisory_xact_lock(REGISTRATION_LOCK_KEY)`, decides
  first-user/admin inside the lock, inserts the user, consumes the invite via
  `consumeInvite(inviteId, userId, tx)`, and returns
  `{ ok: true, userId, isFirstUser } | { ok: false, reason: "username_taken" | "invite_unavailable" | "invite_required" }`.
  Catch the unique violation on `username` with `isUniqueViolation` from
  `src/server/db/errors.ts`. Move `REGISTRATION_LOCK_KEY` here and import it
  back into `webauthn.ts` only if anything there still needs it.
- `src/server/auth/password-account.ts` (or extend `password.ts`) —
  `registerWithPassword({ username, displayName, password, inviteId? })`:
  one `db.transaction` that calls `createAccount` then `setPassword(tx, …)`.
- `src/server/http/rate-limit.ts` — add
  `PASSWORD_LOGIN_RATE_LIMIT: RateLimitRule = { limit: 10, windowMs: 15 * 60_000 }`.
  Add `peekRateLimit(key, rule)` beside `checkRateLimit` that reports the
  window state without incrementing it. The login route peeks the key
  `auth-login-user:<normalised username>` before verifying and answers 429
  when the window is exhausted; after a failed verification it calls
  `checkRateLimit` on that key to record the failure; a successful login
  records nothing, so a person signing in from several devices is never
  locked by their own successes. Add `enforceRateLimitKey(key, rule)` in
  `request.ts` returning the same 429 `apiError` shape as `enforceRateLimit`.
- Routes:
  - `src/app/api/auth/password/register/route.ts` — `dynamic = "force-dynamic"`;
    `enforceRateLimit(request, "auth-register", AUTH_RATE_LIMIT)`; body
    `{ username: usernameSchema, displayName: displayNameSchema, password: passwordSchema, inviteToken?: string }`
    with the password-not-username refinement; refuse when already signed in
    (400 "Sign out before creating another account"); bootstrap/invite
    pre-check copied from the verify route (`isFirstUserBootstrap`,
    `findUsableInvite`); `registerWithPassword`; map `username_taken` → 409
    "That username is taken.", `invite_*` → 403 messages already used by the
    verify route; `createSession`; respond `{ ok: true, isFirstUser }`.
  - `src/app/api/auth/password/login/route.ts` — per-IP
    `enforceRateLimit(request, "auth-login", AUTH_RATE_LIMIT)`; parse
    `{ username: usernameSchema, password: z.string().min(1).max(256) }`
    (no minimum-length hint on login: a shorter password is simply wrong;
    confirm the 400 from `parseJsonBody` never echoes field values, and add
    a unit test on the flattened issue shape if it could); per-username peek; `authenticateWithPassword`; null → 401
    "Sign-in failed."; success → `createSession`, `sweepExpiredSessions()`
    opportunistically as the options route does, `{ ok: true }`.
  - `src/app/api/settings/password/route.ts` — `PUT`; `MUTATION_RATE_LIMIT`
    scope `password-save`; `requireApiUser`; body
    `{ currentPassword?: string, newPassword: passwordSchema }`; when the user
    has a password, `currentPassword` is required and must verify (401
    "Current password is incorrect."); when none exists it is ignored;
    `setPassword` then `destroyAllSessionsForUser(userId, { exceptTokenHash: await currentSessionTokenHash() })`
    in one transaction; respond `{ ok: true, sessionsRevoked }`.
- WebAuthn: in `options/route.ts` and `verify/route.ts` the `registration`
  kind returns 401 `unauthorized` without a session; remove `displayName` and
  `inviteToken` from those body schemas; delete `verifyRegistration` and the
  unauthenticated `buildRegistrationOptions` branch in `webauthn.ts` (the
  challenge row keeps a nullable `user_id` column — additive-only schema —
  but is always set now; update the comment). `/api/auth/registration-mode`
  stays.
- Session: `SessionUser` gains `username`; `getSessionUser` selects it;
  `/api/auth/session` returns it unchanged in shape (`user.username`).
- Last-method guard in `passkeys.ts`: inside the existing advisory lock,
  count passkeys and call `hasPassword(tx, userId)`; refuse with reason
  `"last_method"` only when `count <= 1 && !hasPassword`. Route message:
  "This is your only way to sign in. Set a password or add another passkey
  before removing it." Remove the `last_passkey` reason.

## Related Code Files

- Create: `src/server/auth/register-account.ts`,
  `src/app/api/auth/password/register/route.ts`,
  `src/app/api/auth/password/login/route.ts`,
  `src/app/api/settings/password/route.ts`,
  `tests/integration/register-account.test.ts`,
  `tests/integration/passkey-last-method.test.ts`,
  `tests/unit/password-login-rate-limit.test.ts`
- Modify: `src/server/auth/webauthn.ts`, `src/server/auth/password.ts`,
  `src/server/auth/passkeys.ts`, `src/server/auth/session.ts`,
  `src/server/http/rate-limit.ts`, `src/server/http/request.ts`,
  `src/app/api/auth/webauthn/options/route.ts`,
  `src/app/api/auth/webauthn/verify/route.ts`,
  `src/app/api/settings/passkeys/[passkeyId]/route.ts`,
  `src/app/api/auth/session/route.ts` (type only),
  `tests/unit/rate-limit.test.ts`, `tests/integration/auth-challenges.test.ts`
  if it exercises `verifyRegistration`.
- Delete: `verifyRegistration` and the unauthenticated registration branch
  (functions, not files).

## Implementation Steps

1. Extract `createAccount` from `verifyRegistration`; make `verifyRegistration`
   a thin caller first and run the existing integration tests to prove the
   extraction is behaviour-preserving; then delete `verifyRegistration` and
   the unauthenticated branches in both WebAuthn routes and `webauthn.ts`.
2. Add `username` to `SessionUser` and `getSessionUser`; fix type errors
   where `SessionUser` is constructed in tests or mocks
   (`grep -rn "displayName:" tests/dom | head`).
3. Add the per-username rule, `peekRateLimit` and `enforceRateLimitKey`;
   unit tests: peek never increments, ten recorded failures exhaust the
   window, the eleventh peek reports locked, the window resets after 15
   minutes with faked timers.
4. Implement `registerWithPassword` and the register route.
5. Implement the login route; write the generic error once as a constant so
   both failure branches share it byte for byte.
6. Implement the settings password route.
7. Change `removePasskey` to the last-method rule and its route message.
8. Integration tests against Postgres for `createAccount` (first user admin,
   second user needs invite, invite consumed once under concurrency using
   `Promise.all` of two registrations with the same invite → one success),
   `registerWithPassword` (username taken → reason, password stored), and the
   last-method guard (passkey-only: refused; password + one passkey: allowed
   and sessions revoked except the kept hash).
9. `pnpm test`, `pnpm test:integration`, `pnpm lint`, `pnpm typecheck`.

## Success Criteria

- [x] First registration without invite creates an admin with a password and a session; second registration without invite → 403; with a used invite → 403; with a fresh invite → 201/200 and the invite is marked used.
- [x] Login: correct → 200 + cookies; wrong password and unknown username → identical 401 body; the 11th attempt for one username after ten failures inside 15 minutes → 429 from a different `X-Forwarded-For` address; ten successful logins never lock the name.
- [x] No response or log line contains a submitted password (grep the route and `parseJsonBody` error path).
- [x] WebAuthn `registration` kind without a session → 401; with a session → adds a passkey as before.
- [x] `removePasskey` on a passkey-only account with one passkey → `last_method`; on a password account with one passkey → deleted, other sessions revoked.
- [x] `PUT /api/settings/password` requires the current password only when one exists; revokes other sessions.
- [x] `SessionUser.username` populated; typecheck clean; all three vitest projects green.

## Risk Assessment

- Behaviour drift while extracting `createAccount`: mitigated by the
  two-step refactor in step 1 with the existing tests run in between.
- Timing leak on the 429 path: a locked username answers faster than a
  verified one. Acceptable and intended (the limiter exists to stop
  guessing); the generic-error requirement applies to 401 responses.
- `createSession` uses `cookies()` and cannot run in integration tests; route
  handlers are covered end-to-end in phase 4's Playwright journey, and the
  service functions carry the integration coverage here.
- Removing passkey registration strands a browser that cached the old
  register page: the page is a client component fetched fresh after deploy,
  and the service worker never caches `/api/*`, so the worst case is a stale
  form that receives 401 from the options route and shows its error.
