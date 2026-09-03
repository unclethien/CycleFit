---
phase: 2
title: "Design foundation: tokens, icons, primitives, sheets, tab bar"
status: completed
priority: P1
effort: "3d"
dependencies: [1]
---

# Phase 2: Design foundation: tokens, icons, primitives, sheets, tab bar

## Overview

Copy openGym's design tokens and component CSS into `globals.css`, alias
Tailwind's tokens to them so every existing screen recolours at once, add
theme and accent to the profile with a flash-free pre-paint script, port the
icon set, the shared controls, the sheet and toast stack, and replace the
four-tab bar with openGym's five-slot bar. After this phase the app is
openGym-coloured everywhere and every later screen has its primitives.

## Requirements

- Functional:
  - `globals.css`: openGym's `:root`, `[data-theme="light"]` and the eight
    `[data-accent]` blocks copied verbatim (lines 20-113 of `index.css`),
    then `@theme` aliases per plan decision 2 (keep the five `--color-scale-*`
    values), then a `@layer components` block with openGym's classes needed
    by the primitives (`#tabbar`, `.card`, `.row`, `.seg`, `.seg-sel`,
    `.switch`, `.stepper`, `.field`, `.sheet`, `.center`, `.backdrop`,
    `.toast`, `.btn*`, `.vfade`, list/section classes) copied with the header
    comment. `color-scheme` follows `data-theme`.
  - Theme and accent: migration adds `user_profiles.theme text not null
default 'dark'` and `accent text not null default 'lime'` (check
    constraints on the allowed values); the existing
    `/api/settings/preferences` route carries them (`preferencesSchema` in
    `src/lib/settings/preferences.ts`, repository
    `src/server/repositories/profile.ts`); Settings gets an
    "Appearance" section (Theme segmented dark/light, accent swatch row) in
    openGym's grammar. `src/features/ui/theme.ts` mirrors the values to
    `localStorage` (`cyclefit.theme`, `cyclefit.accent`) and sets
    `document.documentElement.dataset.theme/accent` plus the `theme-color`
    meta. `src/app/layout.tsx` inlines a script of a few hundred bytes (pinned at ≤ 350 in
    `tests/dom/theme.test.tsx`) that reads the
    two keys before paint and sets the attributes (no request data, so the
    static shells stay static).
  - Icons: `src/components/icon.tsx` ported from `Icon.jsx` (all paths,
    `ICON_NAMES` as a union type, `1em` sizing, `--icon-stroke`).
  - Controls: `src/components/controls.tsx` (or one file per control if over
    ~300 lines) ported from `ui.jsx`: `NumberField`, `TextField`,
    `TextArea`, `SearchField`, `Switch`, `Segmented`, `Stepper`, `Slider`,
    `Check`, `Section`, `Row`, `SelectRow`, `Button`. `SelectRow` opens a
    sheet through the sheet store, not `bindUI`. Option controls keep
    emitting `pick-<field>-<value>` test ids where they replace
    `fields.tsx` usages; `fields.tsx` remains until Phase 5 removes it.
  - Sheets and toast: `src/features/ui/sheet-store.ts` (external store:
    `openSheet(render, { kind, locked })` → `{ id, close, lock }`,
    `closeSheet`, `closeAll`, `toast(msg)`), `src/features/ui/sheets.tsx`
    (renders the stack with backdrop, `sheet` slides from the bottom,
    `center` is a modal; locked sheets ignore backdrop taps; body scroll
    locked while open), `src/features/ui/toast.tsx`. Mounted once in
    `(app)/layout.tsx`. Accessibility is hand-written, no Radix: the top
    sheet is `role="dialog" aria-modal`, focus moves into it on open and back
    on close, Tab is trapped inside it, Escape closes an unlocked sheet.
    Input flows become sheets; detail pages (history detail, exercise
    detail) stay routes.
    <!-- Updated: Validation Session 1 - copied controls, no shadcn; sheets vs routes -->
  - Tab bar: `bottom-nav.tsx` rebuilt as openGym's `#tabbar`: Today
    (`house`, `nav-today`), Plan (`calendar`, `nav-plan`), centre button
    (`dumbbell` "Start" / `play` "Resume", `nav-start`, goes to `/workout`;
    the `rec` pulse when a session is active, read from
    `use-active-session`), Stats (`chart`, `nav-stats`, routes to `/history`
    until Phase 6), Library (`list`, `library-link`). `history-link` leaves
    the bar; no e2e spec clicks it (verified), only
    `tests/dom/bottom-nav.test.tsx:54`, which changes to `nav-stats`.
  - Rest timer bar: `src/features/workouts/rest-timer.tsx` restyled as
    openGym's `RestTimer` (fixed above the tab bar, progress line, ±15 s,
    skip). Behaviour unchanged (timestamp-based).
- Non-functional: `/today` and `/workout` remain `force-static` (grep for
  `dynamic = "force-static"` unchanged; `pnpm build` output lists them as
  static); reduced-motion rule copied; all buttons ≥ 44 px; DOM tests for
  every primitive; Lighthouse installability unchanged (`e2e/pwa.spec.ts`).

## Architecture

```
src/app/globals.css        openGym tokens (copied) → @theme aliases → component layer (copied)
src/app/layout.tsx         inline pre-paint script (theme/accent from localStorage)
src/features/ui/theme.ts   applyPrefs(theme, accent), useThemePrefs() (profile query → mirror)
src/features/ui/sheet-store.ts, sheets.tsx, toast.tsx
src/components/icon.tsx, controls.tsx
src/features/navigation/bottom-nav.tsx   five slots, centre start/resume
src/features/workouts/rest-timer.tsx     openGym RestTimer look
drizzle/0011_profile_theme_accent.sql     (next number after 0010; name from drizzle-kit)
```

Data flow for theme: profile query resolves → `applyPrefs` sets attributes
and mirrors to `localStorage`; on cold start the inline script applies the
mirror before React; when the profile differs (another device changed it)
the query result wins and re-applies.

## Related Code Files

- Create: `src/components/icon.tsx`, `src/components/controls/` (one file
  per control plus `index.ts`; `controls.tsx` would have passed 300 lines),
  `src/features/ui/theme.ts`, `src/features/ui/prepaint-script.ts` (the
  inline script as an exported string so a test can run it),
  `src/features/ui/appearance-sync.tsx`, `src/features/ui/sheet-store.ts`,
  `src/features/ui/sheets.tsx`, `src/features/ui/toast.tsx`,
  `src/features/settings/appearance-section.tsx`,
  migration via `pnpm db:generate` (`drizzle/0011_profile-theme-accent.sql`)
- Create tests: `tests/dom/icon.test.tsx`, `tests/dom/controls.test.tsx`,
  `tests/dom/sheets.test.tsx`, `tests/dom/theme.test.tsx` (theme helpers,
  pre-paint script, `AppearanceSync`), `tests/dom/bottom-nav.test.tsx`
  (rewritten). The theme/accent round trip and the check-constraint test
  live in the existing `tests/integration/preferences-route.test.ts` rather
  than a new `profile-theme.test.ts`: it already owns that route.
- Modify: `src/app/globals.css`, `src/app/layout.tsx`, `src/app/manifest.ts`
  (colours to `#000000`), `src/app/(app)/layout.tsx`,
  `src/features/navigation/bottom-nav.tsx`,
  `src/features/workouts/rest-timer.tsx`, `work-timer.tsx`, `timer-bar.tsx`
  (the bar is `#timer`, fixed above the tab bar, and toggles `body.resting`),
  `tests/dom/setup.ts` (stub `window.scrollTo`),
  `tests/dom/preferences-screen.test.tsx`,
  `src/features/settings/preferences-screen.tsx` (Appearance section),
  `src/server/db/schema/profile.ts`,
  `src/app/api/settings/preferences/route.ts`,
  `src/lib/settings/preferences.ts`, `src/server/repositories/profile.ts`,
  `tests/unit/preferences-schema.test.ts`, a new
  `src/lib/settings/appearance.ts` for theme/accent labels,
  `tests/dom/bottom-nav.test.tsx`, `docs/DATA_MODEL.md`,
  `docs/PWA.md`, `docs/DESIGN_SYSTEM.md`
- Delete: nothing

## Implementation Steps

1. Back up the dev database (`docs/BACKUP_RESTORE.md`). Add the two columns
   to `profile.ts`, generate and run the migration, extend the preferences
   route schema and repository, integration test round-trips both fields and
   rejects an unknown accent.
2. Copy the token blocks into `globals.css` with the origin header; add the
   `@theme` aliases; run the app and fix any utility that used an opacity
   modifier on an aliased colour (`grep -rn 'accent/\|surface/\|ink/' src`).
   Screenshot Today before and after into the plan's `reports/`.
3. Port `Icon.jsx` → `icon.tsx`; DOM test renders every name without
   throwing and asserts the `1em` box.
4. Port `ui.jsx` controls; DOM tests per control (value change, disabled,
   test-id passthrough, `Segmented` keyboard arrows, `Stepper` step and
   decimal, `Row` accessory variants).
5. Sheet store + renderer + toast; DOM tests: open/close, stacking, locked
   ignores backdrop, `center` kind, toast auto-dismiss (fake timers).
6. Pre-paint script and `theme.ts`; DOM test loads the layout HTML string
   with a seeded `localStorage` and asserts attributes before any effect.
7. Rebuild the tab bar; update `tests/dom/bottom-nav.test.tsx`; add
   `nav-start` behaviour test (no active session → `/workout`
   start state; active → resume label).
8. Restyle the rest timer bar. Appearance section in Settings with DOM test.
9. `pnpm verify`, `pnpm test:integration`, `pnpm test:e2e`. Commit:
   `feat(ui): adopt the openGym design system tokens, icons, controls, sheets
and tab bar`.

## Success Criteria

- [x] Every existing screen renders in openGym's palette with zero component
      edits beyond the tab bar and rest timer (visual check + screenshots:
      `reports/screens/after-*.png`, iPhone 13 viewport — onboarding, Today
      dark, Settings dark, Settings light/sky preview, Today light/sky. No
      "before" pair: the old palette is in commit `8fe34d2` if one is wanted).
- [x] Theme and accent persist on the profile and apply before first paint
      (`tests/dom/theme.test.tsx` runs the inline script against a seeded
      `localStorage`; `tests/integration/preferences-route.test.ts` round
      trips both columns and hits the check constraint).
- [x] Icon, controls, sheets, toast have DOM tests; the header-guard test
      sees the origin header on each copied file (21 headed files).
- [x] Five-slot bar with icons; centre start/resume works; `nav-stats`
      reaches history.
- [x] `/today` and `/workout` still static (`pnpm verify` output lists both
      as ○ Static); offline cold-start e2e green.
- [x] All suites green: `pnpm verify`, `pnpm test:integration` (403),
      `pnpm test:e2e` (30, after `db:migrate` on the e2e database — the new
      migration has to be applied there too; `reset-database.ts` already says
      so).

## Notes from the build

- `NumberField` keeps the committed value inside the draft state rather than a
  ref: the copied ref-during-render pattern trips `react-hooks/refs`, and the
  behaviour (a value changed underneath a draft drops the draft) is the same.
- `TimerBar` is now `section#timer` fixed above the tab bar and toggles
  `body.resting`; the two timer bodies render as `display: contents` so
  openGym's `#timer.rest` / `#timer.working` flex rules lay them out directly.
- The Start button's active-session read shares the logger's query keys and
  functions (`readSnapshot`, `listAllOps`, `resolveActiveSession`) without a
  second `SyncEngineProvider`; the user id comes from the cookie through
  `useSyncExternalStore` so the server render (no cookie) and the client's
  first answer differ without a hydration mismatch.
- `Segmented` moves the selection with the arrow keys (DESIGN_SYSTEM.md §3
  promised it); openGym's has none.

## Risk Assessment

- **Opacity modifiers on aliased tokens.** Signal: colour renders as the
  fallback or transparent. Response: step 2 grep; use `--acc-soft`.
- **Inline script vs CSP / Next.js hydration.** Signal: hydration warning
  about `data-theme`. Response: `suppressHydrationWarning` on `<html>` (the
  attribute is intentionally client-set).
- **Sheets trap focus badly on iOS.** Signal: keyboard pushes the sheet off
  screen in the number field. Response: copy openGym's `.sheet` keyboard
  handling (`--sab` padding, `100dvh`), test on the installed PWA in the
  D6-style phone check.
- **Migration on a live dev DB.** Backup first; additive columns with
  defaults; rollback is dropping the columns.
