---
phase: 5
title: "Library, Settings, Login and onboarding"
status: done
priority: P2
effort: "3d"
dependencies: [2]
completed: 2026-09-05
---

# Phase 5: Library, Settings, Login and onboarding

## Overview

Bring the remaining first-party screens into openGym's grammar: the exercise
Library as openGym's `Library.jsx` (search field, filter chips, exercise
rows, restyled detail route), Settings and Security as Section/Row lists, Login and
Register as openGym's `Login.jsx`, and the onboarding form as a sheet-driven
stepper. Retire `fields.tsx` once every consumer uses the Phase 2 controls.
Timebox rule from plan decision 9 applies: if Phase 3 ends after
2026-09-26, Login/Register and onboarding receive tokens only.

**Not triggered.** Phase 3 finished 2026-09-03, well before the cut date, so
Login/Register and onboarding got the full layout rebuild, not tokens-only.

## Requirements

- Functional:
  - **Library** (`library-screen.tsx`, `exercise-filter-bar.tsx`,
    `exercise-cards.tsx`, `exercise-table.tsx`, `exercise-pagination.tsx`,
    `exercise-detail.tsx`, `semantic-search.tsx`, `custom-exercise-form.tsx`):
    `SearchField` at the top with the semantic toggle as a Segmented
    (keyword / meaning); filters (muscle, equipment, modality, source) as
    `.chip` row that opens a filter sheet with `Check` lists; result list as
    openGym's exercise rows (name, primary muscle, equipment, source pill),
    tap → the existing `/library/[id]` detail route restyled in openGym's
    grammar (detail pages stay routes, validation decision; a thumbnail slot
    is left for Phase 7); custom exercise form → sheet;
    <!-- Updated: Validation Session 1 - sheets vs routes -->
    pagination as "Load more" Button at list end. Test ids used by
    `e2e/library.spec.ts` kept or updated in the same commit. The table view
    (`exercise-table.tsx`) is removed if nothing else uses it (verify).
  - **Settings** (`preferences-screen.tsx`, `security-screen.tsx`):
    Sections "Appearance" (from Phase 2), "Training" (units Segmented,
    effort scale Segmented, default rest Stepper, wake lock Switch),
    "Account" (Security row → `/settings/security`, sign out), "About"
    (version, licence row opening a sheet with the NOTICE text). Security
    screen: passkey list as Rows with rename/delete action sheet, add
    passkey Button. Test ids `preferences-*`, `save-preferences`,
    `security-link` kept; saving stays explicit (no autosave) to keep the
    existing tests and the offline story simple.
  - **Login / Register** (`login-form.tsx`, `register-form.tsx`,
    `(auth)/*` pages): openGym `Login.jsx` layout: logo mark, app name,
    one `TextField` (username/email as today), primary Button "Continue
    with passkey", secondary link to the other form, error as inline
    `.field-err`. Passkey ceremony (`use-passkey-ceremony.ts`) untouched.
    `e2e/auth.spec.ts` ids kept.
  - **Onboarding** (`onboarding-form.tsx`, `equipment-picker.tsx`): one
    screen with Sections for the nine existing groups (goal, experience,
    unit system, effort scale, available days, max minutes, novelty
    preference, restrictions, equipment; verified in the form) where option
    groups are Segmented or `SelectRow` sheets and
    the equipment picker is a `Check` list sheet; submit Button pinned above
    the tab-bar area. `pick-<field>-<value>` ids kept so the 4b Phase 4
    onboarding e2e and DOM tests stay valid.
  - Remove `src/features/forms/fields.tsx` when `grep -rn "features/forms"
src` returns nothing; move any remaining helper to `controls.tsx`. Eight
    consumers today: four handled in Phase 3 (`cycle-editor`, `day-card`,
    `checkin-form`, `finish-workout`), four here (`custom-exercise-form`,
    `equipment-picker`, `onboarding-form`, `preferences-screen`) plus
    `tests/dom/five-point-scale.test.tsx`. Under the timebox cut (onboarding
    tokens-only) the file stays until onboarding is rebuilt.
- Non-functional: all suites green; screenshots of each screen in both
  themes into `reports/screens-phase-05/`; 44 px targets; no autosave
  behaviour changes.

## Architecture

```
exercises/library-screen.tsx   SearchField + chips + list; filter sheet; detail stays a route
settings/preferences-screen.tsx Sections/Rows; controls from Phase 2
settings/security-screen.tsx    passkey Rows + action sheet
auth/login-form.tsx, register-form.tsx   Login.jsx layout
onboarding/onboarding-form.tsx  Sections + SelectRow sheets + equipment Check sheet
```

Queries and mutations are unchanged; only presentation components and the
control layer move.

## Related Code Files

- Create: `src/features/exercises/filter-sheet.tsx`,
  `src/features/settings/licence-sheet.tsx`
- Create tests: `tests/dom/filter-sheet.test.tsx`,
  `tests/dom/licence-sheet.test.tsx`
- Modify: every file under `src/features/exercises/`,
  `src/features/settings/`, `src/features/auth/`,
  `src/features/onboarding/`, their pages under `src/app/`, their DOM tests,
  `e2e/library.spec.ts`, `e2e/auth.spec.ts`, `docs/DESIGN_SYSTEM.md`
- Delete: `src/features/forms/fields.tsx` (and its test) once unused;
  `src/features/exercises/exercise-table.tsx` if unused

## Implementation Steps

1. ✅ Library: search + chips + list + filter sheet; detail route restyled;
   custom exercise sheet; DOM tests; `library.spec.ts`. Commit `eb86e8b`.
2. ✅ Settings + Security: Sections/Rows; licence sheet reads `NOTICE.md`;
   DOM tests. Commit `2e4d22d`. Deviation: the licence text is not bundled
   at build time as a raw-string import — the server route reads
   `NOTICE.md` from disk at request time instead (see Deviations below).
3. ✅ Login/Register (full rebuild, timebox not triggered); `auth.spec.ts`.
   Commit `25140a8`.
4. ✅ Onboarding to Sections + sheets (full rebuild, timebox not
   triggered); DOM tests; pre-4b onboarding path in `planning.spec.ts` run
   green. Commit `25140a8`.
5. ✅ Removed `fields.tsx`; grep guard clean; screenshots; `pnpm verify`,
   integration, e2e all green. Commits: `eb86e8b feat(library): rebuild
the exercise library with search, chips and sheets`, `2e4d22d
feat(settings): render preferences and security as section lists`,
   `25140a8 feat(auth): restyle login, register and onboarding`. A fourth
   commit, `5928dee docs(reports): record the library rebuild review and
test runs`, sits between steps 1 and 2.

## Success Criteria

- [x] Library, Settings, Login match openGym's screens at 390 px in both
      themes (screenshots). Met: 22 both-theme PNGs in
      `reports/screens-phase-05/` (login, register, settings,
      settings-licence, security, security-passkey-sheet, library,
      library-facet-sheet, library-detail, library-new, onboarding). No
      side-by-side comparison note was written (unlike Phase 3's
      `comparison.md`) — see Unresolved in the sync-back report.
- [x] Onboarding and Security use the shared controls; `pick-*` ids intact.
      Met: `experience-select-<v>`, `novelty-select-<v>`, `pick-day-<n>`,
      `pick-equipment-<slug>` kept; `unit-system-select`/
      `effort-scale-select` replaced by `pick-unit-system-<v>`/
      `pick-effort-scale-<v>` (native selects retired for Segmented), with
      `e2e/planning.spec.ts` and `e2e/offline-workout.spec.ts` updated in
      the same commit (`25140a8`).
- [x] `fields.tsx` gone; no consumer of `features/forms` remains. Met:
      `src/features/forms/fields.tsx` deleted; a repo-wide grep for
      `features/forms/fields` across `src`, `tests`, `e2e` returns nothing
      (verified 2026-09-05); `FieldError` lives in
      `src/components/controls/field-error.tsx`; `five-point-scale.tsx`
      and its test are untouched (not `fields.tsx`, out of scope).
- [x] `library.spec.ts`, `auth.spec.ts`, onboarding journey green. Met:
      Playwright 30/30 across all specs (`auth`, `library`,
      `offline-workout`, `planning`, `pwa`, `workouts`), rerun green after
      the onboarding sheet-host fix below.

## Delivered (2026-09-05)

Four commits, all unpushed: `eb86e8b feat(library): rebuild the exercise
library with search, chips and sheets`, `5928dee docs(reports): record the
library rebuild review and test runs`, `2e4d22d feat(settings): render
preferences and security as section lists`, `25140a8 feat(auth): restyle
login, register and onboarding`.

Verified: `pnpm verify` green (97 files / 1164 tests incl. integration;
lint, typecheck, format, standalone output); DOM 43 files / 402 tests;
unit 54 files / 762 tests; Playwright 30/30.

Reviews: `code-reviewer-260905-0400-library-rebuild.md`,
`code-reviewer-260905-0950-settings-security-screens.md` (4 findings, all
fixed), `code-reviewer-260905-1030-auth-onboarding-screens.md` (1 Critical
fixed, 2 Low accepted as-is) — all under `plans/reports/`.

Tests: `tester-260905-0353-library-rebuild.md`,
`tester-260905-0950-settings-security-screens.md`,
`tester-260905-1030-auth-onboarding-screens.md` — all under
`plans/reports/`.

## Deviations from this file's plan text (reality wins, not rewritten away)

(a) **Licence sheet does not bundle `NOTICE.md` at build time.** Step 2 said
"import as raw string"; instead the server route
(`src/app/(app)/settings/page.tsx`) reads `NOTICE.md` from disk at request
time, `next.config.ts` traces it into the standalone output
(`"/settings": ["./NOTICE.md"]`), a missing file logs a warning and hides
the sheet, and `e2e/auth.spec.ts` opens the sheet to prove the file ships.
Reason: one copy of the notice, no bundler loader needed. Found as a code
review finding and fixed same session (silent read-failure case).
(b) **Login keeps no username field.** The requirements line "one
`TextField` (username/email as today)" applies to Register's name field
only — Login stays discoverable-credentials-only (no field), matching the
pre-existing ceremony and `auth.spec.ts`.
(c) **Equipment picker stays preset-first chips, not a `Check`-list sheet.**
The requirements line calls for "the equipment picker is a `Check` list
sheet"; it ships as the preset-first chip design from the D6 slice instead,
because the presets and their tests are newer than this phase file
(`pick-equipment-<slug>` kept).
(d) **New file beyond this phase's Related Code Files:**
`src/app/onboarding/layout.tsx`, mounting the sheet host (`<Sheets />`) on
the onboarding route. `/onboarding` sits outside the `(app)` route group
that normally mounts it; a code review pass caught the restriction-pattern
picker being dead on the real route before this file existed. Fixed same
session; `e2e/planning.spec.ts` now opens the pattern sheet to prove it.
(e) **Chip markup duplicated, not shared.** The day-picker and equipment
picker each hand-roll their own chip button rather than a shared control
(unlike `FieldError`, which was extracted). Flagged in review as Low,
accepted as-is — no test or behaviour risk, only a future-maintenance note.
(f) **File names differ from this file's Requirements/Related Code Files
text.** `exercise-cards.tsx`, `exercise-table.tsx` and
`exercise-pagination.tsx` never existed under those names in this rebuild;
the list, its thumbnail-slot row and pagination all live in
`src/features/exercises/exercise-list.tsx` (page-at-a-time rows, "Show
more" `Button`). The table view is confirmed gone (success criterion met);
this is a naming drift in the plan text, not a scope gap.

## Risk Assessment

- **Library performance with 3,240 rows.** The list is paginated today;
  keep pagination as "Load more" rather than infinite scroll to avoid a new
  intersection-observer dependency. Signal: dev tools long task > 100 ms on
  filter change.
- **Timebox.** Login/Register and onboarding are the first to drop to
  tokens-only (plan decision 9). Signal: Phase 3 end date. Response:
  record the cut in plan.md and this file's status note. Did not fire —
  see Overview.
- **4b Phase 4 collision on onboarding.** If 4b Phase 4 has landed first, its
  submit flow (generation inside submit) must be preserved when restyling;
  read its phase file before step 4.
