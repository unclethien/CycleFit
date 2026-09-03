---
phase: 5
title: "Library, Settings, Login and onboarding"
status: pending
priority: P2
effort: "3d"
dependencies: [2]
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

1. Library: search + chips + list + filter sheet; detail route restyled;
   custom exercise sheet; DOM tests; `library.spec.ts`.
2. Settings + Security: Sections/Rows; licence sheet reads `NOTICE.md`
   content bundled at build time (import as raw string); DOM tests.
3. Login/Register (or tokens-only under the timebox rule); `auth.spec.ts`.
4. Onboarding to Sections + sheets (or tokens-only); DOM tests; run the 4b
   onboarding e2e if it has landed, otherwise the pre-4b onboarding path in
   `planning.spec.ts`.
5. Remove `fields.tsx`; grep guard; screenshots; `pnpm verify`,
   integration, e2e. Commits: `feat(library): rebuild the exercise library
with search, chips and sheets`, `feat(settings): render preferences and
security as section lists`, `feat(auth): restyle login, register and
onboarding`.

## Success Criteria

- [ ] Library, Settings, Login match openGym's screens at 390 px in both
      themes (screenshots).
- [ ] Onboarding and Security use the shared controls; `pick-*` ids intact.
- [ ] `fields.tsx` gone; no consumer of `features/forms` remains.
- [ ] `library.spec.ts`, `auth.spec.ts`, onboarding journey green.

## Risk Assessment

- **Library performance with 3,240 rows.** The list is paginated today;
  keep pagination as "Load more" rather than infinite scroll to avoid a new
  intersection-observer dependency. Signal: dev tools long task > 100 ms on
  filter change.
- **Timebox.** Login/Register and onboarding are the first to drop to
  tokens-only (plan decision 9). Signal: Phase 3 end date. Response:
  record the cut in plan.md and this file's status note.
- **4b Phase 4 collision on onboarding.** If 4b Phase 4 has landed first, its
  submit flow (generation inside submit) must be preserved when restyling;
  read its phase file before step 4.
