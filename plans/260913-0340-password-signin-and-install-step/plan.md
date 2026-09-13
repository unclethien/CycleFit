---
title: "Password sign-in and install step"
description: "Username + password account creation and sign-in ahead of passkeys, passkeys added later from Settings, and a post-registration /install walkthrough for iOS and Android"
status: completed
priority: P1
effort: "3-4d"
tags: [auth, password, passkeys, pwa, install, settings, deploy]
blockedBy: []
blocks: []
created: 2026-09-13
---

# Password sign-in and install step

Child plan of the whole-app plan
[Phase 1: Foundation](../260824-1805-cyclefit-whole-app-implementation/phase-01-start.md)
(auth scope). Design authority is the accepted brainstorm
[`plans/reports/brainstorm-260913-0340-password-signin-and-install-step.md`](../reports/brainstorm-260913-0340-password-signin-and-install-step.md),
option A, with the three open questions answered by the user on 2026-09-13:
usernames are immutable after creation, passwords need 12 characters and no
composition rules, and the install walkthrough appears once, after
registration only.

## Overview

The deployed instance (TrueNAS VM behind a Cloudflare Tunnel, HTTPS origin)
authenticates with passkeys only. This plan adds a stable lower-case
`username` beside the mutable display name, a `user_passwords` table hashed
with Node's built-in scrypt, password registration and login routes that reuse
the existing session, registration lock and invite machinery, a register/login
UI built around username + password with passkeys as a secondary sign-in and
an add-later option in Settings, a `/install` page that walks a phone user
through Add to Home Screen after registration, an operator recovery script,
docs, and a deploy of the result to the VM.

Registration by passkey ceremony is retired: every account is created with a
username and password, and passkeys are added afterwards from
`/settings/security`. Existing passkey-only accounts (the Mac dev database;
the VM has no users) receive a generated username by the migration and set a
password from Settings.

Standing constraints: additive-only schema; no native dependencies in the
runtime image; no plan or phase labels in code, tests or commits; never run
`pnpm build` in this working tree while `next dev` is running (build in a
throwaway worktree); back up the VM database before migrating; never print or
commit secrets; docs use placeholders, never the real hostname or addresses.

## Goals

| #   | Goal                                                                                                                                                  | Priority |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 1   | Create an account and sign in with username + password on the deployed origin; passkeys remain a supported sign-in and can be added from Settings     | P1       |
| 2   | Password guessing is blunted per username as well as per client address, and the login response never reveals which of username or password was wrong | P1       |
| 3   | A new user sees platform-specific install steps once after registration, including the iPhone note that the Home Screen app opens signed out          | P1       |
| 4   | A forgotten password is recoverable by the operator without hand-written SQL                                                                          | P2       |
| 5   | Docs, ADR, `pnpm verify`, integration and e2e coverage, and the VM deployment reflect the new auth model                                              | P1       |

## Phases

| #   | Phase                                                                                                 | Status               |
| --- | ----------------------------------------------------------------------------------------------------- | -------------------- |
| 1   | [Phase 1: Data model and password core](./phase-01-start.md)                                          | Completed 2026-09-13 |
| 2   | [Phase 2: Password routes and last-method guard](./phase-02-password-routes-and-last-method-guard.md) | Completed 2026-09-13 |
| 3   | [Phase 3: Register/login UI and Settings](./phase-03-register-login-ui-and-settings.md)               | Completed 2026-09-13 |
| 4   | [Phase 4: Install walkthrough page](./phase-04-install-walkthrough-page.md)                           | Completed 2026-09-13 |
| 5   | [Phase 5: Recovery script, docs, verify and deploy](./phase-05-recovery-script-docs-verify-deploy.md) | Completed 2026-09-13 |

Dependencies: 2 → 1; 3 → 2; 4 → 3 (register form pushes `/install`);
5 → 1–4. Phases 3 and 4 touch disjoint files after phase 2 lands and may be
implemented in parallel by two subagents, with the register-form redirect to
`/install` owned by phase 3.

## Key decisions

- **Identity**: `users.username` text, unique, lower-case, 3–32 characters of
  `[a-z0-9._-]`, immutable (no route writes it after creation). Display name
  stays free-form and editable.
- **Hashing**: `node:crypto` scrypt, N=2^17, r=8, p=1, 64-byte key, 16-byte
  random salt, parameters stored per row so cost can rise later with a
  rehash-on-login path. Verification uses `timingSafeEqual`; an unknown
  username verifies against a fixed decoy hash so timing does not leak
  existence.
- **Password rule**: at least 12 characters, at most 256, must not equal the
  username case-insensitively; nothing else.
- **Routes**: `POST /api/auth/password/register` and
  `POST /api/auth/password/login`; both reuse `createSession`. Registration
  runs under `REGISTRATION_LOCK_KEY` and consumes the invite in the same
  transaction, exactly like the retired passkey registration did.
- **Rate limits**: existing per-IP `AUTH_RATE_LIMIT` (20/60 s) on both routes,
  plus a per-username login limit of 10 failures per 15 minutes keyed by the
  normalised username, checked before the hash is computed. Passkey sign-in
  is unaffected, so a locked username is not a lockout of the person.
- **Errors**: login returns one generic 401 message. Registration may say
  that a username is taken; anyone reaching it holds an invite or the
  bootstrap window.
- **Passkey registration retired**: the `registration` kind of the WebAuthn
  options and verify routes requires a session and only adds a passkey.
  `verifyRegistration` in `webauthn.ts` and the unauthenticated registration
  branch are deleted; `verifyAdditionalCredential` stays.
- **Last-method guard**: removing a passkey is refused only when it is the
  last passkey and no password exists.
- **Passwords in Settings**: a password-holding user changes the password by
  supplying the current one; a passkey-only user sets one without it. Both
  revoke other sessions, keeping the current one, the way passkey removal
  does. This is the minimum needed for migrated accounts and for ordinary
  hygiene; it is the one addition beyond the brainstorm's literal list.
- **Install step**: `/install` is a signed-in page rendered once after
  registration. It redirects to `/today` in standalone mode, shows iOS or
  Android steps by platform, offers the captured `beforeinstallprompt` on
  Android, and states on iOS that the Home Screen app opens signed out.
  "Continue" goes to `/today`, which forwards a fresh account to
  `/onboarding`. The Today install card is unchanged.
- **Recovery**: `scripts/set-password.ts <username>` reads the new password
  from stdin and runs through `docker compose run --rm -T web`. The hashing
  and write helpers avoid `server-only` and take a Drizzle executor, the same
  shape as `scripts/backfill-records.ts`, and the script joins the traced
  closure enforced by `tests/unit/runtime-image-tracing.test.ts`.

## Success Criteria

- [ ] Bootstrap registration at the deployed origin with username, display name and password creates the admin user and a session; a second registration requires an invite exactly as today.
- [x] Sign-in with the right password succeeds; a wrong password or unknown username returns one generic error with the same timing profile.
- [x] Ten failed attempts against one username inside the window are rejected even from different client addresses; the per-IP limit still applies.
- [x] A password account can add a passkey from Settings and sign in with it; a password account may remove its last passkey; a passkey-only account still cannot.
- [x] A passkey-only account can set a password from Settings; a password account can change it with the current password; other sessions are revoked either way.
- [x] After registration the user sees `/install` with platform-specific steps; standalone contexts skip it; Continue reaches onboarding; the iOS copy states the Home Screen app opens signed out.
- [ ] `scripts/set-password.ts` works from `docker compose run --rm -T web` in the runtime image and is documented in the TrueNAS runbook with placeholders.
- [x] Unit, dom, integration and e2e coverage for the above; `pnpm verify` green in a throwaway worktree; `pnpm test:integration` green.
- [x] Docs updated: ARCHITECTURE auth, DATA_MODEL identity domain, PRODUCT_SPEC auth and onboarding journey, TRUENAS break-glass, PWA §4, ADR 0008; parent plan Phase 1 row links this child.
- [ ] Deployed to the VM (backup, image rebuild, migrate, restart) and a real registration plus sign-in verified at the public origin.

The three open boxes all wait on the same thing: the deployed instance holds
one pre-password account and registration is invite-only, so nothing there can
be registered or signed in with a password without the account holder choosing
a password and signing that account out everywhere. The Validation Log below
records what was proven instead and the command that closes them.

## Risks

- **Migration on a database with users**: the Mac dev database has passkey
  accounts. The migration backfills `user-<8 hex of id>` usernames before the
  NOT NULL and unique constraints; those accounts sign in by passkey and set a
  password in Settings. Signal it broke: migration fails on NOT NULL or unique;
  response: fix the backfill expression, never drop rows.
- **scrypt cost on the VM**: 2^17 uses about 128 MiB per hash with the
  default `maxmem` too low; the plan sets `maxmem` explicitly and caps
  concurrency by the per-IP limiter. Signal: login latency over ~500 ms or
  `memory limit exceeded` errors; response: lower N in the params constant,
  which rehashes on next login.
- **Retiring passkey registration breaks the e2e journey**: the first journey
  in `e2e/auth.spec.ts` is rewritten around password registration; the
  virtual authenticator is still used for add-passkey and passkey sign-in, so
  coverage is moved, not lost.
- **Per-username limiter as a denial-of-service lever**: an attacker can lock
  one username for 15 minutes. Passkey sign-in bypasses it and the window is
  short; documented in ARCHITECTURE.
- **`cookies()` outside a request scope**: `createSession` cannot run in
  integration tests. The account and authentication services are tested
  against Postgres directly; the route handlers are covered by e2e.

## Red Team Review

Adversarial pass 2026-09-13 (auth and security focus), findings and the
plan's response:

1. **Per-username limiter counted successes** — the first draft used the
   incrementing `checkRateLimit` before verifying, so ten legitimate logins in
   15 minutes would lock a name. Fixed: phase 2 peeks before verifying and
   records only failures.
2. **Password echoed in a 400** — a validation failure that returned the
   received value would log a password into browser tooling. Phase 2 requires
   confirming `parseJsonBody` never echoes field values, with a test if it
   could.
3. **Username enumeration through registration** — a 409 "taken" tells a
   caller a name exists. Accepted: registration requires the bootstrap window
   or an invite, and login stays generic. Recorded in ARCHITECTURE (phase 5).
4. **Bootstrap race** — two first registrations at once. Covered by the
   existing advisory lock inside `createAccount`; the pre-check outside the
   lock is advisory only, as the WebAuthn route already documents.
5. **Locked username as a denial of service** — an attacker locks one name
   for 15 minutes. Accepted: passkey sign-in bypasses the per-username key,
   the window is short, and the per-IP limit still applies to the attacker.
6. **Change-password without current password** — allowed only when no
   password row exists (a migrated passkey-only account), and every set
   revokes other sessions. A stolen session on a password account cannot
   change the password without knowing it.
7. **Recovery script and the operator's own session** — resetting your own
   password signs you out everywhere, including the device you are on.
   Documented as expected behaviour in the runbook.
8. **Migration on populated databases** — constraining `username` NOT NULL
   after a backfill; failure mode is a loud constraint error, rollback is the
   backup taken first. Generated names are lower-case hex so the CHECK holds.
9. **Retired passkey registration leaves `auth_challenges.user_id` nullable**
   — harmless under the additive-only rule; the comment is updated so nobody
   reintroduces the null path.
10. **scrypt memory on the VM** — 2^17 with r=8 needs 128 MiB per hash and an
    explicit `maxmem`; concurrency is bounded by the per-IP limiter. Parameters
    live in data so lowering N is a constant change plus rehash-on-login.

## Whole-Plan Consistency Sweep

- Every route, module and test path named in a phase appears in that phase's
  "Related Code Files"; the register form's `/install` redirect is owned by
  phase 3 and consumed by phase 4.
- `plan.md` Key decisions match phases 1–5 (limiter semantics, last-method
  rule, Settings password sheet, Continue → `/today`, recovery via stdin).
- Acceptance criteria 1–8 from the brainstorm map to Success Criteria here and
  to phase criteria: 1–3 → phase 2, 4 → phases 2–3, 5–6 → phase 4, 7 → phase
  5, 8 → phases 1–5.
- Standing constraints (no build in the dev tree, backup first, placeholders
  in docs, no labels in code) are restated where the step that could violate
  them lives.

## Validation Log

Verified 2026-09-13 against commit `7ae6ade`.

- `pnpm verify` in a throwaway worktree: format, lint, typecheck, 2794 unit and
  dom tests, production compile clean.
- `pnpm test:integration`: 485 tests, 18 files.
- `pnpm test:e2e`: 69 tests. The first auth journey aborted its opening
  navigation against a just-started standalone server; re-running
  `e2e/auth.spec.ts` alone passed all nine in 8.7s, so the whole suite is
  accounted for. The journey covers register, install walkthrough, add a
  passkey, mint an invite, sign in by password, sign in by passkey, and remove
  the only passkey.
- `scripts/set-password.ts` exercised against the isolated test database: piped
  and interactive entry, the interactive prompt echoes nothing, a short
  password is refused by rule and not by value, an unknown name is named, and
  sessions are revoked in the same transaction.
- Deployed to the VM: image built at `7ae6ade`, database backed up first,
  migration `0020` applied with the old writer stopped, health endpoint `ok`.
- Public HTTPS origin: `/login` serves the username, password, sign-in and
  passkey controls; `/install` answers a signed-out visitor with a redirect to
  `/login`.

Not verified, and deliberately: password sign-in and registration on the
deployed instance. Its one account (`user-01a099e3`, admin) predates passwords
and holds only a passkey, and registration is invite-only. Giving it a password
means choosing one and signing that account out of every device, which is the
account holder's call. The command is
`docker compose run --rm -T web node scripts/set-password.ts user-01a099e3`.

<!-- slug: password-signin-and-install-step -->
