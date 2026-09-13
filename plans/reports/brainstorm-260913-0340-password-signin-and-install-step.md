---
title: Username + password sign-in ahead of passkeys, then an install step
date: 2026-09-13
status: recommendation
related:
  - plans/260824-1805-cyclefit-whole-app-implementation/plan.md
  - docs/ARCHITECTURE.md
  - docs/PWA.md
---

# Brainstorm: password sign-in first, passkeys later, install step after signup

## Summary

CycleFit is deployed at a public HTTPS origin and authenticates with passkeys
only. The user wants account creation and sign-in with a username and password
first, passkeys added later from Settings, and a screen after account creation
that walks a phone user through installing the PWA on iOS and Android.

The recommendation is a separate, stable `username` beside the mutable display
name, a password hash stored in its own table using Node's built-in scrypt, the
existing session and invite machinery reused unchanged, and a dedicated
`/install` page shown once after registration that also tells iPhone users they
will sign in again after opening the Home Screen app.

## Contract

**Outcome.** On the deployed instance a new user creates an account with a
username, display name and password, lands on an install walkthrough for their
phone, continues into onboarding, and later signs in with username + password.
Passkeys stay available: a password account can add one from Settings and sign
in with it; existing passkey sign-in keeps working.

**Constraints.**

- Self-hosted single-user app: no email delivery exists, so no email
  verification or emailed reset. Recovery stays operator-driven.
- Keep the first-user bootstrap and invite model (`REGISTRATION_LOCK_KEY`,
  invite consumption in the same transaction).
- Reuse the session model (`cyclefit_session` opaque token, hash in DB,
  75-day TTL, `cyclefit_user` companion cookie). One session type for both
  sign-in methods.
- No native dependencies in the Docker image: the runtime image is a Node 24
  standalone build; `argon2`/`bcrypt` add a native build step and a second
  place the image can break. `node:crypto` scrypt needs nothing.
- Rate limits must cover password guessing: today's limiter is per client IP
  (`AUTH_RATE_LIMIT`, 20 req/60 s), which is weak against a single account.
- Passkey env (`PASSKEY_RP_ID`, `PASSKEY_ORIGIN`) stays required; passkeys are
  still a supported method.
- Repo rules: no plan/phase labels in code, conventional commits, tests in
  the three vitest projects plus the e2e auth journey.

**Non-goals.** Email or SMS verification, emailed password reset, OAuth,
TOTP/MFA, per-user session policies, a multi-tenant upgrade path, redesigning
the Today-screen install card.

**Acceptance criteria.**

1. Bootstrap registration at the deployed origin with username, display name
   and password creates the admin user and a session; a second registration
   requires an invite exactly as today.
2. Sign-in with the right password succeeds; a wrong password or unknown
   username returns one generic error with the same timing profile; the
   response never says which was wrong.
3. Ten wrong attempts against one username inside the window are rejected
   even from different client addresses; the per-IP limit still applies.
4. A password account can add a passkey from Settings and sign in with it; a
   password account may remove its last passkey; a passkey-only account still
   cannot.
5. After registration the user sees `/install` with platform-specific steps
   (iOS Share → Add to Home Screen; Android Chrome menu → Install app, or the
   native prompt when `beforeinstallprompt` fired). Already-installed
   (standalone) contexts skip the page. "Continue" leads to onboarding.
6. The iOS copy states that the Home Screen app opens signed out and to sign
   in again with username and password there.
7. Operator recovery for a forgotten password is documented and works from
   `docker compose run --rm web <script>` without hand-written SQL.
8. Unit, dom, integration and e2e coverage for the above; `pnpm verify` green
   in a throwaway worktree; docs updated (ARCHITECTURE auth section,
   PRODUCT_SPEC auth/onboarding, TRUENAS break-glass, PWA §4, one ADR).

## Evidence inspected

- `src/server/db/schema/auth.ts`: users (`id`, `displayName`, `isAdmin`),
  `user_credentials` (WebAuthn only), `sessions`, `auth_challenges`,
  `user_invites`. No username, email or password anywhere.
- `src/server/auth/webauthn.ts`, `session.ts`, `invites.ts`, `passkeys.ts`:
  registration and login are two-step WebAuthn ceremonies; registration runs
  under an advisory lock; `passkeys.ts` refuses to remove the last passkey.
- `src/features/auth/register-form.tsx` collects display name (+ invite
  token) and pushes `/today`; `login-form.tsx` is a single "Sign in with
  passkey" action with no identifier field.
- `src/server/http/rate-limit.ts`: fixed-window per client address, scopes
  `auth-options`/`auth-verify`/`auth`.
- `src/features/pwa/install-guidance.tsx`: dismissable Today card, `isIos()`
  and standalone detection, iOS and generic copy, re-openable from Settings.
- `docs/PWA.md` §4 describes an install screen "on first visit"; the shipped
  form is the Today card. `docs/TRUENAS_DEPLOYMENT.md` break-glass is SQL.
- Platform fact that shapes the install step: an iOS Home Screen web app has
  its own cookie jar, so the session created in Safari is not present when
  the installed app opens. Android Chrome shares the profile, so the
  installed app is already signed in.

## Options

### A. Separate `username` + `user_passwords` table, scrypt (recommended)

Add `users.username` (unique, case-insensitive, 3–32 chars, `[a-z0-9._-]`)
and a `user_passwords` table (`user_id` PK/FK cascade, `hash`, `salt`,
`params` for cost versioning, timestamps). Verify with `crypto.scrypt` and
`timingSafeEqual`; unknown usernames verify against a fixed decoy hash so
timing does not leak existence. New routes `POST /api/auth/password/register`
and `POST /api/auth/password/login` reuse `createSession`, the registration
lock and invite consumption. Add a per-username limiter scope.

- Load-bearing assumption: scrypt at OWASP-recommended cost (N=2^17, r=8,
  p=1, ~64 MB) is acceptable on the 8 GiB VM and on login latency. Fails first
  if the VM is memory-starved during a build while someone signs in; the
  mitigation is the cost parameter being data, not code.
- Worst case: a future move to argon2 means a rehash-on-login path, which the
  `params` column already allows.

### B. Reuse display name as the login identifier, hash on `users`

Smallest diff: make `displayName` unique and add `passwordHash` to `users`.

- Fails first the moment two people want the same display name, or the
  single user renames themselves and forgets the new login. Display name is
  mutable in Settings today; turning it into an identifier changes its
  meaning everywhere it is shown.
- Worst case: identity semantics tangled into a presentation field; migration
  later to a real username is a data fix on a live database.

### C. Email as identifier with `argon2`

Industry default shape, but the app has no mail path and never will for a
single user; `argon2` needs native compilation in the image.

- Fails first at the Docker build (native module) and at recovery (an email
  field nobody can send to).
- Worst case: a heavier image and a field that exists to satisfy a pattern.

**Recommendation: A.** It is the smallest design that keeps identity stable,
keeps passkeys first-class, adds no dependency, and is cheapest to change.

## Flow decisions folded into A

- **Register page** becomes username + display name + password (+ invite
  token when not bootstrapping). The passkey ceremony leaves the signup form;
  adding a passkey is the existing Settings flow.
- **Login page** is username + password with a secondary "Sign in with a
  passkey" action using the existing discoverable ceremony.
- **After registration**: push `/install`, a page under the auth route group
  that renders the platform steps, offers the native prompt on Android when
  available, skips itself in standalone mode, and continues to onboarding.
  It reuses `isIos()` and the standalone check from `install-guidance.tsx`;
  the Today card stays as the reminder for people who skipped.
- **Last-passkey guard** in `passkeys.ts` becomes "last sign-in method":
  removing the last passkey is allowed when a password exists.
- **Recovery**: `scripts/set-password.ts <username>` reading the new password
  from stdin (never argv), run through `docker compose run --rm web`, replaces
  the SQL-only break-glass for the password case. Requires adding the script
  to the image's traced closure, which `tests/unit/runtime-image-tracing.test.ts`
  now enforces.
- **Sessions**: same 75-day TTL for both methods; the threat model is the
  user's own hardware, and a shorter TTL would break the offline queue
  guarantee the TTL exists for.

## Risks

- Password guessing over the public tunnel: per-username limiter plus
  generic errors; Cloudflare in front adds its own rate limiting if wanted.
- Two identifiers (username, display name) shown in Settings must be labelled
  clearly so the user knows which one signs in.
- The iOS re-sign-in after install is unavoidable; the copy must say so or
  the first phone experience looks like a bug.
- The e2e auth spec is built around a virtual authenticator; it needs a
  password journey added, not replaced, so passkey coverage stays.

## Handoff

Next: `/ak:plan` for a child plan under the whole-app plan (phase 1 auth
scope), then `/ak:cook` with opus implementation subagents. Carry this
contract, option A, the flow decisions and the risks verbatim.

## Unresolved questions

1. Username rules: lower-case only with `.`, `_`, `-`, 3–32 chars, immutable
   after creation. Acceptable, or should renaming be allowed?
2. Minimum password length 12 with no composition rules (NIST style), checked
   against nothing but length and the username itself. Acceptable?
3. Should the install step also appear once after the first sign-in on a new
   device (not only after registration)? Default here is registration only;
   the Today card covers later devices.
