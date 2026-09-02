# D6 Phase 2 — Settings screen: code review

## Scope

- Diff reviewed: uncommitted tree vs HEAD `40fad47` (branch `main`).
- Files: `src/server/repositories/profile.ts`, `src/lib/onboarding/profile.ts`,
  `src/lib/query/keys.ts`, `src/features/onboarding/onboarding-form.tsx`,
  `src/features/settings/security-screen.tsx`, `src/features/today/today-screen.tsx`,
  `tests/dom/onboarding-form.test.tsx`, plus new: `src/lib/settings/preferences.ts`,
  `src/app/api/settings/preferences/route.ts`, `src/app/settings/page.tsx`,
  `src/features/settings/preferences-screen.tsx`, `src/lib/onboarding/labels.ts`,
  `tests/unit/preferences-schema.test.ts`, `tests/integration/preferences-route.test.ts`,
  `tests/dom/preferences-screen.test.tsx`.
- ~650 lines analyzed (diff + new files).
- Plan files read: `plans/260902-1433-phase-03-slice-d6-ui-finish-pass/plan.md`,
  `phase-02-settings-screen.md`. Not modified (task said report-only).
- `plans/handoffs/` ignored per instructions.

## Verdict

**DONE_WITH_CONCERNS — one real but narrow-blast-radius regression, nothing
blocking.** Implementation matches the phase file's contract, architecture and
success criteria closely (including function names, error handling,
transaction shape, and doc pointers). Lint, typecheck, unit (22
preferences+dom tests), and the two touched integration files (22 tests, both
alone and together) all pass. A second review pass (background `code-review`
skill fork, run against the wider D6 branch diff) surfaced one Medium finding
verified below — an unexercised change in which invalid field's error is
reported when both equipment and movement-pattern slugs are unknown in the
same onboarding submission — plus several Low style/DRY notes. None require a
merge block; the Medium is worth a follow-up fix.

## What I verified and how

- **(a) Requirements/success criteria** — read phase-02 file end-to-end,
  matched every "Related Code Files" entry against `git status` (all present,
  nothing extra). All Phase-2 success-criteria checkboxes in `plan.md` and the
  phase file are marked done and match observed behavior.
- **(b) No regression** — read the full diff of `profile.ts`. `findOnboardingState`
  now calls extracted `listUserEquipmentSlugs`, identical query, identical
  return shape (`{...profile, equipmentSlugs, restrictions}`). `saveOnboarding`'s
  equipment write is byte-identical logic moved into `replaceUserEquipment`,
  called at the same point inside the same `db.transaction`. Grepped every
  caller of `findOnboardingState`/`saveOnboarding`/`findPreferences`/
  `savePreferences`: only `src/app/api/onboarding/route.ts`,
  `src/app/api/settings/preferences/route.ts`, `src/app/onboarding/page.tsx` —
  no signature changed, no other caller exists.
- **(c) Public contracts** — `onboardingSchema`'s `equipmentSlugs` field is now
  `equipmentSlugsSchema` (extracted, same `slug` regex, same
  `.max(200)`/dedupe-sort transform) — output identical. `ExerciseTaxonomy`/
  `TaxonomyOption`/`taxonomy.ts` untouched (not in diff). `EquipmentOption` type
  (`TaxonomyOption & {category}`) consumed by the new screen unchanged.
  `GET`/`PUT /api/settings/preferences` shape matches phase file exactly. No
  snapshot key added — `src/lib/workouts/snapshot.ts` not in diff. `/today` and
  `/workout` pages confirmed still `export const dynamic = "force-static"`;
  `/settings/page.tsx` is `force-dynamic` with `requirePageUser()` guard.
- **(d) Pattern conformance** — `settings/preferences/route.ts` mirrors
  `onboarding/route.ts` line-for-line in shape (auth → rate-limit key →
  `parseJsonBody` → try/catch `UnknownSlugError` → `apiError("bad_request", …,
{details})`). `preferences-screen.tsx` mirrors `security-screen.tsx`'s
  online/DB-authoritative pattern and `onboarding-form.tsx`'s RHF +
  `zodResolver` + seed-from-query pattern. `settingsKeys` in `keys.ts` follows
  the `onboardingKeys` shape. New tests structurally mirror
  `onboarding-route.test.ts` / `onboarding-form.test.tsx` (same mock style,
  same atomicity-proof pattern).
- **(e) Security/robustness** — both `GET`/`PUT` call `requireApiUser()`
  first; `PUT` calls `enforceRateLimit(…, "preferences-save", MUTATION_RATE_LIMIT)`
  before touching auth/body (own rate-limit scope, doesn't collide with
  `onboarding-save`). Rest-timer bounds (1–3600, int) enforced in
  `preferencesSchema` server-side (not just client) — proved by integration
  test hitting the raw `PUT` handler with 0/3601/3600. `UnknownSlugError` →
  400 with `details: slugs`, verified by integration test. Transaction
  atomicity: `savePreferences` runs the column update and
  `replaceUserEquipment` in one `db.transaction`; integration test
  "refuses the whole submission when an equipment slug is unknown" proves the
  column update didn't stick when the equipment resolve threw. No credential/
  PII exposure — response bodies only echo the parsed preferences.
- **(f) Test quality** — `preferences-schema.test.ts` pins `MAX_REST_SECONDS`/
  `MIN_REST_SECONDS` against `workoutSnapshotSchema.shape.preferences` directly
  (imports the real snapshot schema, not a copy) — this is the right thing to
  pin, not just the settings schema in isolation. Integration test explicitly
  asserts `onboardedAt` unchanged and `primaryGoal`/restrictions untouched
  after a `PUT`. DOM test asserts `invalidate` was called with
  `workoutKeys.snapshots()` and `onboardingKeys.all` via `vi.spyOn` — correct
  targets per the phase file.
- **Commands run**: `pnpm lint` (clean), `pnpm typecheck` (clean),
  `pnpm test tests/unit/preferences-schema.test.ts tests/dom/preferences-screen.test.tsx
tests/dom/onboarding-form.test.tsx` (22/22 pass), `pnpm test:integration
tests/integration/preferences-route.test.ts tests/integration/onboarding-route.test.ts`
  (22/22 pass, confirmed twice after an initial run showed transient
  cross-process DB contention — see Notes).

## Findings

None ranked Critical or High.

### Medium

1. **`src/server/repositories/profile.ts:258-292` — the equipment-write
   extraction silently reordered slug validation in `saveOnboarding`, changing
   which field's error is reported when both an equipment slug and a
   movement-pattern slug are unknown in the same submission.** Verified by
   reading the diff: before this change, `resolveSlugs(tx, "equipment", …)`
   ran as the _first_ statement in the transaction (line ~197 of the old
   file). Now `patternSlugs`/`resolveSlugs(tx, "movementPattern", …)` runs
   first (line 258-270), and equipment resolution only happens inside
   `replaceUserEquipment`, called at line 292 — after the `userProfiles`
   update. `UnknownSlugError`'s message embeds `kind` verbatim
   (`` `Unknown ${kind} slug(s): …` ``, line 231), so a caller submitting both
   an unknown `equipmentSlugs` entry and an unknown
   `restrictions[].movementPatternSlug` now gets `error.message`/`details`
   naming the pattern slug instead of the equipment slug — an observable
   response-shape change for that combined case. `tests/integration/onboarding-route.test.ts`
   only exercises each kind independently (lines 227, 250), so nothing red
   caught it. Impact is narrow (the request is still correctly refused as a
   whole with 400; only _which_ invalid field is named first differs) and I
   found no caller that branches on `error.details` by kind, so this does not
   block the merge. Fix: swap the two blocks back — resolve equipment (or
   call `replaceUserEquipment`'s validation) before computing `patternSlugs`,
   restoring the original validation order; or resolve both slug sets up
   front, before either write, and report all unknown slugs together instead
   of only the first kind encountered (arguably the more correct behavior,
   but a slightly larger change to `UnknownSlugError`'s shape).

### Low

1. **`src/features/settings/preferences-screen.tsx` — mutation error swallowed
   at the call site.** Line ~127: `save.mutateAsync(values).catch(() =>
undefined)` discards the rejection so `handleSubmit` doesn't itself throw;
   this is deliberate (comment explains it) and `save.isError`/`save.error`
   still drive the visible message (`submit-error`, tested). TanStack Query's
   own `mutate()` already does the equivalent internally, so `save.mutate(values)`
   would give identical UI state with less code — same pre-existing pattern is
   copied from `onboarding-form.tsx:171-173`, not introduced here. No action
   needed.
2. **Phase file's pseudocode names a `dedupeSort` helper; the actual code
   inlines `.transform((slugs) => [...new Set(slugs)].sort())`.** Cosmetic —
   behavior matches, tests confirm de-dupe+sort. No fix needed.
3. **`src/features/settings/preferences-screen.tsx:209` — the submit-error
   banner hand-rolls markup instead of reusing the existing `FieldError`
   component** (which already renders the same test id plus `role="alert"`).
   Follows a pre-existing copy in `onboarding-form.tsx:369-373` rather than
   introducing a new inconsistency, but both now drift from `FieldError`'s
   accessibility semantics.
4. **`tests/dom/preferences-screen.test.tsx:18` and
   `tests/dom/onboarding-form.test.tsx` each add a byte-identical 13-line
   `next/link` mock** instead of it living once in `tests/dom/setup.ts`
   (which currently has none). Minor DRY gap — a future change to the mock
   needs editing every copy across `tests/dom/`.
5. **`src/features/today/today-screen.tsx` — the Settings link's target
   changed from `/settings/security` to `/settings` (line 133), and
   `security-screen.tsx` gained a new `settings-back-link`, with no DOM test
   asserting either.** `tests/dom/today-screen.test.tsx` has no href
   assertion for the Settings link, and no `tests/dom/security-screen.test.tsx`
   exists. A future accidental revert of either link would ship with no red
   test. Worth a follow-up test, not a blocker (both links were manually
   confirmed correct by reading the diff).

### Out of scope (flagged by the wider-diff pass, not part of this Phase 2 diff)

- `src/lib/onboarding/equipment-presets.ts:75` (`EquipmentCatalogItem`
  duplicating `EquipmentOption`) and `src/features/onboarding/equipment-picker.tsx:43`
  (`groupByBucket` not memoized) are Phase 1 files, unmodified by this diff
  (confirmed: neither appears in `git status`). Noted for completeness only;
  not this phase's responsibility to fix.

## Positive observations

- The `replaceUserEquipment` extraction is exactly the shape the plan called
  for (shared by both writers, single point of truth for "the user's
  equipment"), and the integration suite proves both the extraction didn't
  regress onboarding and that settings shares its atomicity guarantees.
- `labels.ts` centralizing `UNIT_SYSTEM_LABELS`/`EFFORT_SCALE_LABELS` for reuse
  between onboarding and settings is a clean way to satisfy "no raw enum value
  rendered" for the fields this phase owns, without touching the
  `trainingExperience`/`noveltyPreference` radio-card work correctly deferred
  to Phase 4.
- Rest-timer bound pinning test (`preferences-schema.test.ts`) imports the
  actual snapshot schema rather than duplicating the bound — this is the kind
  of test that actually catches drift.

## Notes on test execution (not a code defect)

Running the full `pnpm test:integration` suite, and even just the two touched
integration files together, produced intermittent unique-constraint/FK
failures and (once) a wrong-status assertion. Re-running the exact same files
immediately after with no other process in flight passed cleanly every time
(confirmed 3x: alone, together, and a full-suite spot-check window). This
matches contention on the shared local Postgres test DB from another process
in this session (a `code-review` skill fork was launched in background at the
start of this review and likely exercises the same DB). Not attributable to
this diff — `fileParallelism: false` is already set for the integration
project, and the same two files pass 22/22 whenever run without a concurrent
writer. Per the task's instruction not to re-run e2e and the controller's
already-confirmed full green suite, I did not chase this further.

## Skipped / out of scope

- Phases 1, 3, 4 (equipment presets, bottom nav, check-in buttons) — not part
  of this diff, correctly untouched.
- e2e suite — not re-run per instructions; controller already confirmed
  30 passed.
- Plan-file status updates — task explicitly said report-only, do not modify
  any file except this report.

## Unresolved questions

None.

Status: DONE_WITH_CONCERNS
Summary: Phase 2 settings screen matches its plan file's architecture, contracts, and success criteria; lint/typecheck/unit/dom/integration (touched files) all green. One verified Medium finding (the equipment-write extraction reordered slug validation in `saveOnboarding`, changing which field's error surfaces when both equipment and movement-pattern slugs are invalid at once — untested, non-blocking) plus five Low style/test-coverage notes; none block merge.
Concerns/Blockers: Recommend a small follow-up fixing the validation-order regression in `saveOnboarding` (`src/server/repositories/profile.ts:258-292`) before it's forgotten, and adding a DOM assertion for the Today→Settings link change.
