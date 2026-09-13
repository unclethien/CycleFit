---
phase: 1
title: "Entry, settings and recovery"
status: complete
priority: P1
effort: "1–2d"
dependencies: []
---

# Phase 1: Entry, settings and recovery

## Overview

Capture the current cross-screen baseline, then make the new account and
returning-user paths coherent in openGym's existing visual language. Password
users must have a usable way to resume their own queued changes.

## Requirements

- Preserve register → install → Today/onboarding, invites and optional passkeys.
- Use actual HTML forms for Login/Register; Enter submits once and show/hide
  password remains a non-submit button. Retain autocomplete and validation.
- Add an always-discoverable training setup link and install-help entry in
  Settings. The existing training link is conditional on missing schedule data.
- Reauthentication offers username/password plus passkey. Both paths share the
  existing post-auth session lookup and queue-owner comparison.
- Keep queued data untouched on wrong credentials, cancellation, network error,
  missing user or mismatched user. Never infer owner from a typed username.
- Style password, install and reauthentication surfaces using existing controls,
  token colors and grouped spacing; do not replace layout utilities on principle.

## Architecture

Reuse the password login endpoint and `PasswordField`; separate authentication
from the shared identity-verification continuation in `ReauthenticationPrompt`.
`engine.markReauthenticated()` only follows confirmed same-user identity.
Identity mismatch must use the existing provider callback that stops the old
engine without deleting its database. No auth API or cookie change.
Each attempt captures its queue owner and generation. After authentication and
again after session lookup, ignore completion if unmounted, superseded or the
owner changed. A cookie write alone is not a reactive identity notification:
retain the provider's explicit confirmation/mismatch callbacks and cached-session
update. Inspect those paths when adding the new method; do not substitute a
second sync provider or infer identity from browser storage.

Install help must be reopenable from Settings even after dismissal; navigation
must not auto-clear the dismissal flag or re-run registration. Retain the
standalone skip and native-prompt fallback. Training setup uses the existing
route; retain all fields and generation/approval behavior, rather than replacing
onboarding with an invented wizard or stripping the equipment picker.

## Related Code Files

- Modify: `src/features/auth/login-form.tsx`, `register-form.tsx`,
  `password-field.tsx`; `src/features/offline/reauthentication-prompt.tsx`;
  `src/features/settings/preferences-screen.tsx`;
  `src/features/pwa/install-walkthrough.tsx`, `install-guidance.tsx`.
- Read/protect: `src/features/offline/sync-engine-provider.tsx`,
  `src/app/api/auth/password/login/route.ts`, `src/app/api/auth/session/route.ts`,
  `src/features/onboarding/onboarding-form.tsx`, `src/components/controls/`.
- Tests: `tests/dom/login-form.test.tsx`, `register-form.test.tsx`,
  `reauthentication-prompt.test.tsx`, `sync-engine-provider-reauthentication.test.tsx`,
  `preferences-screen.test.tsx`, `install-walkthrough.test.tsx`;
  `e2e/auth.spec.ts`, `e2e/offline-workout.spec.ts`.
- Docs after implementation: owning passages of `docs/DESIGN_SYSTEM.md`,
  `docs/OFFLINE_SYNC.md`, `docs/PWA.md` only.

## Implementation Steps

1. Read the source review and current Next docs before editing. Use an isolated
   checkout. Inventory live ports/processes; do not start or stop the user's dev
   environment. Capture all mapped screens before changes with deterministic
   test fixtures, at 375px/desktop and in light/dark themes. Include disabled AI,
   empty, loading, offline and expired-session states. No production account.
   Before broad implementation, use `ak-frontend-design` to prepare a compact
   annotated layout/interaction brief for Today/idle Start, focused workout and
   overview using the current tokens and pinned reference. Show current set,
   next action, timer, group navigation and pending/completed feedback. Have
   Astra High assess that brief against the accepted journey; keep it within
   this plan's reports. This is a bounded design checkpoint, not a new brand.
2. Reproduce keyboard and reauthentication gaps with focused DOM tests. Protect
   the existing wrong-user stop path before adding the password branch.
3. Wrap auth fields/primary actions in forms with `onSubmit`; audit nested
   buttons. Provide associated field errors and prevent duplicate submission.
4. Add password reauth and use one session-owner verification function for both
   sign-in methods. Disable competing controls while authenticating/checking.
   Test a delayed session lookup resolving after owner change/unmount: the old
   attempt must never resume its engine or mutate queued data.
5. Add Settings entries and adapt install/recovery hierarchy using existing
   `Section`, `Row`, `Button`, `PasswordField`. Keep profile editing and saving
   functional when navigating to help; avoid silent loss of unsaved settings.
6. Run changed DOM tests, lint/typecheck and focused browser auth/recovery flows.
   Capture keyboard focus, mobile viewport and post-install fallback evidence.

## Todo

- [x] Baseline captures and all-screen disposition matrix recorded. Deferred to
      phase 4 and re-scoped: no capture was taken before these edits, so the
      baseline is the `main@57c76e8` tree captured from an isolated worktree
      rather than a pre-edit screenshot run. Delivered there —
      `captures/before/` (21 screens × 4 variants), `captures/after/`
      (47 × 4) and the matrix in
      [the phase 4 report](./reports/phase-04-visual-and-journey-acceptance.md).
- [x] Annotated training layouts and interaction brief make the visible outcome
      concrete before broad UI changes.
      ([design brief](./reports/design-brief-training-flow.md))
- [x] Password-only user can reauthenticate without registering a passkey.
- [x] Same owner resumes exactly once; mismatch/error/cancel never drains old work.
- [x] Enter submits forms once; toggle, secondary passkey and navigation do not submit.
- [x] Settings help/setup reachable for fully onboarded and older profiles.
- [x] Existing first-run order, onboarding fields and invite rules preserved.

## Success Criteria

Every scenario above passes in current tests; capture proof distinguishes
simulated browser behavior from manual iPhone/Android installation.

## Risk Assessment

Highest risk: associating queued changes with the wrong authenticated account.
If any identity test fails, stop this slice; do not weaken the assertion or
clear queues. Install help and settings link changes must not trigger profile
mutations by visiting. Roll back the frontend commit if required; no migration.
