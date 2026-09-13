---
phase: 3
title: "Register/login UI and Settings"
status: completed
priority: P1
effort: "6h"
dependencies: [2]
---

# Phase 3: Register/login UI and Settings

## Overview

Rebuild the register and login screens around username + password, keep
passkeys as a secondary sign-in on the login screen, and give
`/settings/security` a Sign-in section that shows the username, sets or
changes the password, and keeps the existing add/rename/remove passkey
controls with copy that reflects the last-method rule.

## Requirements

- Functional: registration collects username, display name, password and,
  when the instance is invite-only, the invite token; success pushes
  `/install` (phase 4's page) and refreshes. Login collects username and
  password; a secondary "Sign in with a passkey" button runs the existing
  discoverable ceremony. Settings shows the username read-only, offers
  "Set a password" or "Change password" depending on `hasPassword`, and the
  passkey footer explains the last-method rule.
- Non-functional: browser autofill works (`autoComplete` `username`,
  `new-password`, `current-password`; `type="password"` with a show/hide
  toggle; `autoCapitalize="none"`, `autoCorrect="off"`, `spellCheck={false}`
  on the username field); client validation uses the same zod schemas as the
  routes; errors render in the existing `role="alert"` pattern with
  `data-testid="auth-error"`; the shared `TextField`/`Button` controls from
  `@/components/controls` are used, no new UI primitives; mobile-first
  layout unchanged (`page auth` classes).

## Architecture

- `src/features/auth/register-form.tsx` — drop `usePasskeyCeremony`; fields
  username (`data-testid="username-input"`), display name (existing test id),
  password (`data-testid="password-input"`), invite (existing). Validate with
  `usernameSchema`, `displayNameSchema`, `passwordSchema` and the
  password-not-username refinement before submit; `useMutation` posting to
  `/api/auth/password/register` through `fetchJson`; map `fetchJson` errors
  to the alert; on success `router.push("/install"); router.refresh()`. The
  bootstrap heading and lead stay; the lead for invite mode changes to
  "Pick a username and password. You can add a passkey later in Settings."
- `src/features/auth/login-form.tsx` — username + password + primary
  "Sign in" (`data-testid="signin-button"`), posting to
  `/api/auth/password/login`; below a divider, secondary Button
  "Sign in with a passkey" (`data-testid="passkey-signin-button"`) calling
  `ceremony.authenticate()`. Both success paths push `/today` and refresh.
  Foot copy: "Have an invite? Create your account."
- `src/features/auth/password-field.tsx` — small controlled input with a
  show/hide toggle button (`aria-pressed`), reused by register, login and
  the Settings sheet.
- `src/features/settings/security-screen.tsx` — new `Section` "Sign-in"
  above passkeys: `Row` "Username" with the value (label text "Used to sign
  in — can't be changed"), `Row` "Password" with value "Set" / "Not set" that
  opens `PasswordSheet`. Server Component `src/app/(app)/settings/security/page.tsx`
  passes `username` and `hasPassword` (query via `hasPassword(db, user.id)`).
  Passkey section footer becomes: "You can remove your last passkey once a
  password is set; without one it stays, or you'd be locked out."
- `src/features/settings/password-sheet.tsx` — modelled on
  `account-name-sheet.tsx`: current password field only when `hasPassword`,
  new password field, submit `PUT /api/settings/password`; on success show
  "Other devices were signed out" when `sessionsRevoked > 0`, invalidate
  nothing (no query holds the password state) and `router.refresh()` so the
  Server Component re-reads `hasPassword`.
- `src/features/today/today-screen.tsx` and anywhere `user.displayName` is
  greeted from: unchanged; username is not shown outside Settings.

## Related Code Files

- Create: `src/features/auth/password-field.tsx`,
  `src/features/settings/password-sheet.tsx`,
  `tests/dom/register-form.test.tsx`, `tests/dom/login-form.test.tsx`,
  `tests/dom/password-sheet.test.tsx`
- Modify: `src/features/auth/register-form.tsx`,
  `src/features/auth/login-form.tsx`,
  `src/features/settings/security-screen.tsx`,
  `src/app/(app)/settings/security/page.tsx`,
  `src/app/(auth)/register/page.tsx` and `login/page.tsx` (metadata copy if
  it mentions passkeys), `src/features/auth/use-passkey-ceremony.ts` (remove
  the unauthenticated `register` branch that sent `displayName`/`inviteToken`;
  keep `register` for add-passkey and `authenticate`).
- Delete: none.

## Implementation Steps

1. Build `PasswordField` and its dom test (toggle switches `type`).
2. Rewrite `RegisterForm`; dom test with `fetchJson` mocked: bootstrap mode
   hides invite, invite mode shows it, client validation blocks an
   11-character password and a username with a space without a request,
   409 from the server renders in the alert, success calls `router.push("/install")`.
3. Rewrite `LoginForm`; dom test: submit posts `{ username, password }`,
   401 renders "Sign-in failed.", the passkey button triggers the ceremony
   mock, success pushes `/today`.
4. Trim `use-passkey-ceremony.ts` to add-passkey + authenticate; fix its
   callers (`security-screen.tsx`).
5. Add the Sign-in section and `PasswordSheet`; dom test for the sheet in
   both modes (current password field present only when `hasPassword`).
6. Update the security page Server Component to pass `username` and
   `hasPassword`.
7. Reread `docs/DESIGN_SYSTEM.md` control conventions before styling; no new
   CSS classes unless an existing one cannot express the divider between the
   password form and the passkey button.
8. `pnpm test` (unit + dom), `pnpm lint`, `pnpm typecheck`; manual check on
   the running dev server at `http://localhost:3000/register` and `/login`
   without starting a second dev server.

## Success Criteria

- [x] Bootstrap registration through the UI on the dev server creates the account and lands on `/install` (phase 4) or, until phase 4 exists, a 404 that proves the redirect target — phases 3 and 4 merge together before verification.
- [x] Login with username + password works; wrong password shows one generic message; passkey sign-in still works for an account that has one.
- [x] Settings shows the username and password state; setting a password on a migrated passkey-only account works; changing requires the current password.
- [x] The passkey footer copy matches the last-method rule; removing the last passkey on a password account succeeds in the UI.
- [x] dom tests green; no `usePasskeyCeremony` import remains in `register-form.tsx`.

## Risk Assessment

- Password managers on iOS need `autoComplete="new-password"` on register and
  `"current-password"` on login to offer save/fill; missing attributes make
  the first phone experience feel broken. Checked on a phone in phase 5.
- Two identifiers on one screen confuse: the Settings row label says which
  one signs in, and the display name row keeps its "Your name" wording.
- `router.refresh()` after registration must precede navigation to `/install`
  reading the session; the existing forms already do push + refresh, and
  `/install` is a Server Component guard so it reads the cookie on the
  server anyway.
