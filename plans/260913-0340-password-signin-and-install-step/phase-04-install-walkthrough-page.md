---
phase: 4
title: "Install walkthrough page"
status: completed
priority: P1
effort: "6h"
dependencies: [3]
---

# Phase 4: Install walkthrough page

## Overview

Add `/install`, a signed-in page shown once right after registration that
walks the user through adding CycleFit to the Home Screen on iOS or
installing it on Android, offers the native prompt on Android when the
browser fired `beforeinstallprompt`, skips itself when already running
standalone, warns iPhone users that the installed app opens signed out, and
continues into the normal Today/onboarding flow. Then rewrite the e2e auth
journey around password registration.

## Requirements

- Functional: platform detection picks iOS or Android steps and shows the
  other platform in a collapsed `<details>`; a non-phone browser sees a
  "open this on your phone" note with both step lists collapsed; Android shows
  an "Install" button when the deferred prompt is available and falls back to
  the menu steps otherwise; iOS copy says "The Home Screen app opens signed
  out. Sign in there with your username and password."; standalone display
  mode replaces the page with `/today`; "Continue" navigates to `/today`
  (which forwards a fresh account to `/onboarding`); "Continue" also marks
  the Today card's `DISMISSED_KEY` so the reminder card does not nag the user
  who just read the steps.
- Non-functional: no new dependency; reuse detection helpers rather than
  duplicating them; server-side auth guard (`requirePageUser`) like
  `/onboarding`; page works offline-agnostic (it is a network page, no
  service-worker exemption needed); accessible headings and an ordered list
  for the steps; the e2e passkey coverage is moved into the password journey,
  not dropped.

## Architecture

- `src/features/pwa/platform.ts` — extract from `install-guidance.tsx`:
  `isIos()`, new `isAndroid()` (UA contains "Android"), `isStandalone()`
  (`matchMedia("(display-mode: standalone)")` or `navigator.standalone`), and
  the `useSyncExternalStore`-based `useDisplayMode()` snapshot already used
  by the card. `install-guidance.tsx` imports from here; its public API and
  `DISMISSED_KEY` stay.
- `src/features/pwa/use-install-prompt.ts` — captures `beforeinstallprompt`
  on `window` from mount, stores the event, exposes `{ available, prompt() }`;
  `prompt()` calls `event.prompt()` and clears on `appinstalled`.
- `src/features/pwa/install-walkthrough.tsx` — client component:
  `useDisplayMode()`; when standalone, `router.replace("/today")` in an
  effect and render nothing; otherwise heading "Install CycleFit", lead
  "Installing puts it on your Home Screen and keeps your workouts safe offline",
  platform sections:
  - iOS: 1 Tap Share, 2 Add to Home Screen, 3 Add; then the signed-out note.
  - Android: Install button when `available`, else 1 Open the Chrome menu,
    2 Install app / Add to Home screen, 3 Install.
    Buttons: primary "Continue" (`data-testid="install-continue"`) → sets
    `DISMISSED_KEY`, `router.push("/today")`. Test ids `install-steps-ios`,
    `install-steps-android`, `install-native-button`.
- `src/app/install/page.tsx` — Server Component: `requirePageUser()`,
  `metadata.title = "Install"`, `dynamic = "force-dynamic"`, renders the
  walkthrough. Sibling of `src/app/onboarding/page.tsx`, outside the `(app)`
  group so it gets no tab bar.
- Register form (phase 3) already pushes `/install`.
- `docs/PWA.md` §4 rewrite is in phase 5; this phase only changes code.

## Related Code Files

- Create: `src/features/pwa/platform.ts`, `src/features/pwa/use-install-prompt.ts`,
  `src/features/pwa/install-walkthrough.tsx`, `src/app/install/page.tsx`,
  `tests/dom/install-walkthrough.test.tsx`, `tests/dom/platform.test.ts`
- Modify: `src/features/pwa/install-guidance.tsx` (import helpers),
  `e2e/auth.spec.ts`, `e2e/support/*` if a password helper is useful
  (`registerWithPassword(page, {...})`, `signInWithPassword(page, {...})`),
  other e2e specs that register through the passkey form
  (`grep -rln "register-button\|display-name-input" e2e`).
- Delete: none.

## Implementation Steps

1. Extract `platform.ts`; run the existing `tests/dom` PWA tests to confirm
   the card is unchanged.
2. Write `use-install-prompt.ts` and the walkthrough; dom tests stub
   `navigator.userAgent`/`platform`, `matchMedia`, dispatch a fake
   `beforeinstallprompt` with a `prompt` spy, and assert: iOS shows the
   signed-out note and no native button; Android shows the native button
   after the event and the menu steps before it; standalone calls
   `router.replace("/today")`; Continue sets `DISMISSED_KEY` and pushes
   `/today`.
3. Add the page and its guard.
4. Rewrite `e2e/auth.spec.ts` first journey: fresh instance → `/register`
   → fill username, name, password → lands on `/install` (assert heading and
   `install-continue`) → Continue → `/today|/onboarding` → `/settings/security`
   shows the username and the password state "Set" → add a passkey with the virtual authenticator (`passkey-row` count
   1. → create invite → sign out → sign in with password → sign out → sign
      in with passkey → remove the only passkey (allowed because a password
      exists) → sign out. Second journey: invite-only registration with password
      (no invite → forbidden message; with invite → success). Third: wrong
      password shows the generic error; a passkey-only account cannot remove its
      last passkey is now covered by an integration test (phase 2) since the UI
      cannot create one.
5. Grep other e2e specs for the old registration flow and switch them to the
   password helper.
6. Run `pnpm test` (dom) and `pnpm lint`/`typecheck`. Run `pnpm test:e2e`
   only in the throwaway worktree during phase 5, because it needs a
   standalone build.

## Success Criteria

- [x] On the dev server, a fresh registration lands on `/install`; visiting `/install` signed out redirects to `/login`.
- [x] Desktop Chrome shows the phone note; a device-emulated iPhone UA shows iOS steps with the signed-out note; an Android UA shows the Android steps and the Install button after `beforeinstallprompt`.
- [x] Standalone display mode never renders the page (dom test).
- [x] Continue lands on onboarding for a fresh account and the Today card stays dismissed afterwards.
- [x] `e2e/auth.spec.ts` covers password registration, password login, passkey add and sign-in, and last-passkey removal on a password account; no spec references the retired passkey registration form.

## Risk Assessment

- `beforeinstallprompt` may fire before the component mounts; the hook
  registers on mount only, so a fast Chrome could miss it and the page falls
  back to the menu steps. Acceptable; a module-level listener installed from
  the root layout would be the fix if it proves common on the phone check.
- iOS UA detection on iPadOS reports as Mac; the desktop path shows both
  lists collapsed, so an iPad user can still find the steps.
- The Playwright virtual authenticator behaviour after the registration
  refactor: the add-passkey path from Settings is what the journey now
  exercises, and it uses the same ceremony code as today.
