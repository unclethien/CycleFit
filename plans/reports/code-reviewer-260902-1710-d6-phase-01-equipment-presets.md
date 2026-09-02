# Code Review: D6 Phase 1 — Equipment categories and presets

Plan: `plans/260902-1433-phase-03-slice-d6-ui-finish-pass/phase-01-start.md` (+ `plan.md` decisions 2-3)
Reviewed uncommitted working tree only. No files modified by this review.

## Scope

- New: `drizzle/0010_categorise-equipment.sql`, `drizzle/meta/0010_snapshot.json`,
  `src/lib/onboarding/equipment-presets.ts`, `src/features/onboarding/equipment-picker.tsx`,
  `tests/unit/equipment-presets.test.ts`, `tests/dom/equipment-picker.test.tsx`
- Modified: `drizzle/meta/_journal.json`, `src/features/onboarding/onboarding-form.tsx`,
  `src/server/repositories/taxonomy.ts`, `tests/fixtures/exercise-catalog.ts`,
  `tests/dom/onboarding-form.test.tsx`, `tests/integration/onboarding-route.test.ts`,
  `docs/DATA_MODEL.md`
- ~450 LOC analyzed (diff + new files).
- Verification run: `pnpm lint` (clean), `pnpm typecheck` (clean, `tsc --noEmit` 0 errors),
  `pnpm test` unit+dom (68 files / 772 tests, all green). `test:integration` / `test:e2e`
  not run per task scope (owned by tester agent / DB access).

## Overall Assessment

Clean, well-scoped implementation that matches the plan and design decisions exactly for
what Phase 1 actually ships (data migration + onboarding UI). Migration SQL literals match
`plan.md` decision 2's slug lists character-for-character (counted 14/9/15/1). No schema
change, snapshot copy is byte-identical except `id`/`prevId`. Public contracts
(`ExerciseTaxonomy.equipment`, `onboardingSchema`, snapshot keys, `/today`+`/workout`
force-static) are untouched. `ChipField` is still used both for day chips in
`onboarding-form.tsx` and directly in `custom-exercise-form.tsx` (unchanged) — no dead
imports. No correctness bugs in what ships today; a second independent pass (below)
surfaced real, non-blocking forward-risk and cleanup items worth addressing before or
during Phase 2, since `EquipmentPicker` is explicitly built for Phase 2 reuse.

## Critical Issues

None.

## High Priority Findings

None.

## Medium Priority Improvements

1. **`revealed` state goes stale if `selected` changes after mount from outside the
   picker's own `onChange`** — `src/features/onboarding/equipment-picker.tsx:50`. The
   `useState(() => bucketsOf(catalog, selected))` initializer only runs once. Today's
   only consumer (`onboarding-form.tsx`) is safe because `/onboarding/page.tsx` awaits
   `findOnboardingState` server-side before the form (and picker) ever mount, so
   `selected` is final at mount. But `phase-02-settings-screen.md:78-81` has the
   settings screen seed RHF `defaultValues` from `useQuery(settingsKeys.preferences())`
   — a client-side load that typically resolves _after_ first render. If that screen
   mounts `EquipmentPicker` with `selected=[]` and later calls `form.reset(data)` once
   the query resolves, the picker's `revealed` set was already computed from the empty
   array: the saved equipment stays selected and gets submitted, but its chips never
   reveal and can't be unticked. Not a bug in this diff — the docstring at
   `equipment-picker.tsx:27-28` promises Phase 2 reuse "unchanged," and this is the
   condition under which that promise breaks. Worth a note in the Phase 2 plan (e.g.
   mount the picker only after the query resolves, or derive `revealed` with a
   `useEffect`/key-reset instead of a lazy initializer) rather than discovering it
   mid-Phase-2. Not blocking for this Phase 1 commit.
2. **`e2e/support/seed-catalog.ts` equipment rows carry no `category`** —
   `e2e/support/seed-catalog.ts:36-39`. This file was not touched by this diff (unlike
   `tests/fixtures/exercise-catalog.ts`, which was updated to carry categories). Every
   row seeded for Playwright lands under "Other" in the picker's grouping. Today's e2e
   onboarding specs (`e2e/planning.spec.ts`, `e2e/offline-workout.spec.ts`) never touch
   equipment, so nothing fails now — but any future e2e spec that presses
   `equipment-preset-commercial` or `equipment-preset-home` will silently select nothing
   (only "Everything" would work, since it includes the `null` bucket) and could pass or
   fail for the wrong reason. Worth a one-line fixture fix whenever e2e coverage touches
   equipment, or a comment in `seed-catalog.ts` flagging the gap now. Not blocking today.
3. **`equipment.category` is closed-set data stored as bare `text` with no `CHECK`
   constraint** — `src/server/db/schema/exercises.ts:153`, `drizzle/0010_categorise-equipment.sql`.
   `docs/DATA_MODEL.md:16-17`'s own convention is "Postgres enums via Drizzle for closed
   sets; text + check for sets AI normalization may extend." The four buckets here are a
   closed, hand-curated set (not AI-extensible), so by the project's own stated rule this
   arguably wants a `CHECK` constraint, not bare text. This is a pre-existing schema
   decision (the `category` column predates this diff; the diff only writes values into
   it) rather than a regression introduced here, and the plan's own Risk Assessment
   already accepts the trade-off (mitigation: the migration-literal unit test, signal:
   "a bucket label renders with no chips in dev"). Flagging as a documented, accepted gap
   rather than something to fix in this commit — the only guard against a future typo'd
   migration literal is a unit test that string-parses one specific `.sql` file
   (`tests/unit/equipment-presets.test.ts:23`), which would not catch a typo introduced
   in a _later_ migration (e.g. `0011_*.sql` recategorising an import).

## Low Priority Suggestions

1. **Naming: `revealEverything()` vs the "Everything" preset** —
   `src/features/onboarding/equipment-picker.tsx:61-63`. This function backs "Add more
   equipment" (reveal remaining buckets, keep selection), not the "Everything" preset
   button (which goes through `applyPreset` like the others). The name is adjacent
   enough to the preset id that a future reader could conflate the two paths. Consider
   `revealRemaining()` or `revealAllBuckets()`. Cosmetic only — behavior is correct and
   covered by tests (`equipment-picker.test.tsx:98-112` vs `:114-130`).
2. **`selected={[...selected]}` at `equipment-picker.tsx:102`** — not noise: `ChipField`
   (`src/features/forms/fields.tsx:47`) types `selected: string[]` (mutable), while
   `EquipmentPicker`'s prop is `readonly string[]`. The spread is the minimal fix for
   that variance; flagging only so a future refactor doesn't "clean up" what looks
   redundant but is required for `tsc --noEmit` to stay clean.
3. **`toBucket()` silently maps a drifted category string to `null`, with no dev-only
   signal** — `src/lib/onboarding/equipment-presets.ts:93`. The function's own comment
   calls this "the signal that the curation drifted," but nothing observable actually
   fires — the only way to notice is eyeballing the picker or running a manual `select
category, count(*)` query. A `console.warn` in dev (or a stricter check confined to
   the migration-pin unit test, which already exists) would make the "signal" claim true
   rather than aspirational. Cosmetic; the current test coverage already guards the one
   migration file that exists today.
4. **`toggle()` in `equipment-picker.tsx:65` is a fourth near-identical copy of "toggle a
   slug in a selected array"** alongside `exercise-filter-bar.tsx:50` and
   `custom-exercise-form.tsx:80` (both pre-existing, unrelated to this diff). Net
   duplication is unchanged from before this diff — it replaces the now-deleted
   `toggleEquipment` in `onboarding-form.tsx`, so the total count of copies is the same
   (3) — but it's a pre-existing pattern worth a shared helper someday rather than a
   regression from this change. Not actionable in this review's scope.
5. **`OnboardingCatalogs.equipment` inlines a third copy of the equipment-row shape** —
   `src/features/onboarding/onboarding-form.tsx:61` (`{ id; name; slug; category: string
| null }`), alongside `EquipmentOption` (`taxonomy.ts:39`) and `EquipmentCatalogItem`
   (`equipment-presets.ts:79`). The file already imports a `server-only`-adjacent type
   (`OnboardingState` from `@/server/repositories/profile`) the same way `EquipmentOption`
   could be imported here, so this looks like it could just reuse `EquipmentOption[]`
   instead of retyping the shape. Low risk today (the shapes agree), but a future field
   added to `EquipmentOption` would silently not appear here.
6. **`EquipmentPreset.label` is dead** — `src/lib/onboarding/equipment-presets.ts:48,60,66,72`.
   Populated for all three presets; confirmed by grep that nothing in `src/` renders it
   (the picker uses `preset.action`, and buttons key off `preset.id`). Either wire it up
   somewhere (a settings-screen preset menu, per Phase 2?) or drop the field.
7. **No DOM test exercises "Add more" without a preset first** —
   `tests/dom/equipment-picker.test.tsx:98-112` only reaches `equipment-add-more` after
   pressing a preset. The deleted flat-chip flow implicitly covered "no preset, just
   toggle a chip"; nothing today asserts that path still works once `revealEverything`
   is the only way to see chips before any preset press (the pre-preset "no chips"
   assertion at line 45-53 covers the _absence_, not the reveal-then-toggle path once
   "Add more" is pressed cold). A refactor that gated reveal/toggle logic on a prior
   preset would pass every existing test while breaking that path for a real user.
8. **`groupByBucket(catalog)` recomputes on every render with no memoization** —
   `equipment-picker.tsx:43`. Trivial at 39 rows and re-runs identically on every chip
   toggle (the parent re-renders via `useWatch`); `useMemo(() => groupByBucket(catalog),
[catalog])` would make it O(1) after the first render. Not worth doing at this data
   size; noted only in case the catalog grows materially.

## Positive Observations

- Migration literals verified against `plan.md` decision 2: commercial-gym (14),
  home-basic (9), specialty (15), bodyweight (1) — exact slug lists, no drift.
  `tests/unit/equipment-presets.test.ts` additionally pins the SQL file's literals
  against `EQUIPMENT_CATEGORIES` at the source level (reads the actual `.sql` file),
  so migration/code drift fails CI rather than silently hiding rows under "Other".
- `drizzle/meta/0010_snapshot.json` is an exact copy of `0009` except `id`/`prevId`
  (verified via `diff`), matching the "no schema delta" design; `_journal.json` entry
  follows the same shape as prior entries (`version: "7"`, `breakpoints: true`).
- `EquipmentOption = TaxonomyOption & { category: string | null }` (taxonomy.ts:39) is
  the non-noisy choice the plan called out as an alternative to widening the shared
  type — `ExerciseTaxonomy.equipment: TaxonomyOption[]` is untouched, and
  `listExerciseTaxonomy`'s other three callers (`library/page.tsx`, `library/new/page.tsx`,
  `custom-exercise-form.tsx`) are unaffected. Verified via `git diff --stat` (no changes)
  and grep for all `listEquipment`/`ExerciseTaxonomy` call sites.
- `EquipmentPicker` is genuinely presentation-only (value + callback, `useState` only,
  no react-hook-form import), matching the stated Phase 2 reuse requirement.
- The `useState(() => bucketsOf(catalog, selected))` lazy initializer that seeds
  `revealed` only from the first-render `selected` is intentional per the plan
  ("reveal saved buckets" on edit) and is exercised by both
  `equipment-picker.test.tsx:132-139` and `onboarding-form.test.tsx` ("seeds itself from
  what was saved last time"), and is safe for today's only consumer since
  `/onboarding/page.tsx` awaits its data server-side before mount. `toggle`/`applyPreset`
  themselves read `selected`/`catalog` from the current render's props, not a frozen
  closure — no bug there. The one real edge (a _later_ client-side load changing
  `selected` post-mount, relevant to Phase 2) is called out under Medium Priority above.
- `/today` and `/workout` `force-static` guards (`src/app/today/page.tsx:14`,
  `src/app/workout/page.tsx:21`) are untouched — confirmed no diff touches either file.
- Test assertions checked for "passes for the wrong reason": the migration count test
  (`equipment-presets.test.ts:49-65`) subtracts 1 from each statement's quoted-literal
  count to exclude the bucket literal itself — verified this only works because the
  bucket value always appears before the slug list in each `UPDATE` statement, which
  it does in all four statements; not a coincidence but worth noting as a slightly
  fragile pattern if a future migration reorders the SQL.

## Explicit Checks (a–h)

- (a) Acceptance criteria 1–5: all met — SQL literals match, unit test pins the
  migration file itself, DOM tests cover preset-replace/reveal, add-more, chip-id
  stability, and equipmentSlugs shape unchanged in the integration test.
- (b) No regressions at `listEquipment` callers (`/api/onboarding` route,
  `/onboarding` page, `listExerciseTaxonomy`), `ChipField`'s other user
  (`custom-exercise-form.tsx`, confirmed 0 diff), `OnboardingCatalogs` consumers — all
  checked directly, no breakage.
- (c) Public contracts: `/api/onboarding` GET only gains `category` on equipment rows
  (confirmed via route.ts diff-free + `EquipmentOption` return type);
  `ExerciseTaxonomy.equipment` type line unchanged; `onboardingSchema` untouched (no
  diff on `src/lib/onboarding/profile.ts`); `src/lib/workouts/snapshot.ts` untouched.
- (d) Patterns: presentation-only field component (matches `fields.tsx` style),
  hand-written SQL with `--> statement-breakpoint` (matches 0006–0009), drift-guard
  unit test style (matches `onboarding-schema.test.ts`'s approach of pinning source
  literals against a TS const), comment tone/style consistent with the rest of the repo.
- (e) No new lint or type errors — `pnpm lint` and `pnpm typecheck` both clean.
- (f) React correctness in `equipment-picker.tsx`: initializer-from-props-once is
  intentional and tested; no stale closures; `key={bucket ?? "other"}` is stable and
  unique per bucket; `exactOptionalPropertyTypes` (project tsconfig has it on) is
  satisfied — `error?: string | undefined` matches `FieldError`'s expected prop shape,
  confirmed by clean `tsc --noEmit`.
- (g) Migration idempotency/safety: four `UPDATE ... WHERE slug IN (...)` statements,
  re-runnable with identical effect; no schema change; snapshot copy verified correct
  (id/prevId only diff, same line count as 0009).
- (h) Nothing in this diff touches `/today` or `/workout`; both remain `force-static`
  (confirmed no diff on either page file).
- Dead code: `ChipField` import in `onboarding-form.tsx` (line 8) is still used for day
  chips (line 247) — not dead. No other unused imports found by lint.

## Recommended Actions

1. Nothing blocks this Phase 1 commit — data and UI both match the plan, all tests
   pass. Safe to commit as-is.
2. Before Phase 2 (settings screen) starts building on `EquipmentPicker`: read Medium
   Priority item 1 and decide how the settings screen will hand it `selected` (mount
   after the query resolves, vs. reset `revealed` on prop change) so the reuse promise
   in the picker's own docstring actually holds.
3. Whenever e2e coverage first touches equipment picking, add `category` to
   `e2e/support/seed-catalog.ts`'s `EQUIPMENT` rows (Medium Priority item 2) — cheap now,
   silently-wrong-test risk later.
4. Optional cleanup, no urgency: drop or wire up `EquipmentPreset.label` (Low 6), point
   `OnboardingCatalogs.equipment` at `EquipmentOption` instead of a hand-inlined shape
   (Low 5), add a DOM test for reveal-then-toggle without a preset (Low 7).

## Metrics

- Type Coverage: `tsc --noEmit` — 0 errors.
- Lint: `eslint .` — 0 errors, 0 warnings.
- Unit + DOM tests: 772 passed / 772 (68 files), 0 failed, 0 skipped.
- Integration/e2e: not run in this review (out of scope per task instructions).

## Plan File Status

`phase-01-start.md` frontmatter (`status: completed`) and all 5 success-criteria
checkboxes, plus `plan.md`'s Phase 1 row (`Completed`) and its one Phase-1-scoped
success criterion, were already marked complete before this review and match the
verified evidence above. No plan-file edits made (review-only per task instructions).

## Note: concurrent edit observed mid-review

While reviewing, a hook fired reporting `drizzle/0010_categorise-equipment.sql` had
changed on disk to `'home-basics'` (extra `s`) on the home-basic `UPDATE` statement —
which would have mismatched `EQUIPMENT_CATEGORIES` (`"home-basic"`) and broken both the
migration-literal unit test and silently moved 9 rows to "Other". Re-reading the file
immediately after showed it back to the correct `'home-basic'`, and `pnpm test` (772/772)
and the targeted unit test both pass against the current on-disk content. This suggests
another process/agent is actively touching this file in the shared working tree. Nothing
to act on from this review's standpoint — just re-verify literals (`grep "SET
\"category\"" drizzle/0010_categorise-equipment.sql`) immediately before committing,
since this review's tool-run snapshot may not be the final one.

A second, independent finder pass (8 parallel angles + 1 verifier) ran concurrently with
this review and reported back after the initial draft; its findings are folded in above
(Medium 1-3, Low 3-8). It also raised and then itself refuted, with evidence, a claim
that the migration wrote `'home-basics'` — this matches the transient edit this review
independently observed and re-verified as corrected (see below) before that pass reported.

## Unresolved Questions

None.

Status: DONE_WITH_CONCERNS
Summary: Phase 1 diff matches the plan and decisions exactly for what it ships today; lint/typecheck/unit+dom tests all green; no correctness, contract, or regression bugs. Three medium-priority forward-risk/design items (stale `revealed` state ahead of Phase 2 reuse, e2e fixture missing `category`, closed-set data stored as unchecked `text`) and several low-priority cleanup items are worth reading before Phase 2, but nothing blocks this commit.
Concerns/Blockers: none block committing Phase 1 as-is. Two items need attention before Phase 2 reuses `EquipmentPicker`: (1) `revealed` state won't update if `selected` changes after mount from an async load — relevant to the settings screen's `useQuery`-seeded form; (2) `e2e/support/seed-catalog.ts` has no `category` on its equipment fixture, so any future e2e spec that presses an equipment preset would silently select nothing.
