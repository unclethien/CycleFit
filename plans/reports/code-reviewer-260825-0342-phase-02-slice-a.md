# Code Review: Phase 2 Slice A — Exercise Workbook Import Pipeline

## Scope

- Reviewed: `src/server/db/schema/{exercises,imports,index}.ts` (+ `.ts`-extension
  edits to `auth.ts`/`profile.ts`), `drizzle/0002_*.sql` + snapshot,
  `src/server/imports/exercise-database/{parser,normalize,modality,dedupe,importer,report}.ts`,
  `scripts/import-exercises.ts`, `tests/fixtures/exercise-workbook.ts`,
  `tests/unit/exercise-import-normalization.test.ts`,
  `tests/integration/exercise-import.test.ts`, and the diffs to
  `package.json`/`Dockerfile`/`next.config.ts`/`tsconfig.json`.
- ~2,300 lines analyzed (code + tests + migration SQL).
- Independently verified (not just re-reading the revision log): `pnpm typecheck`
  clean, `pnpm lint` clean, and live queries against the real `cyclefit` dev DB
  (3,240 exercises, 57 muscles/39 equipment/40 patterns, 3 `import_runs` rows
  matching dry/real/forced-reimport counts in the revision log).
- No source, test, config, or doc file was modified.

## Overall Assessment

The pipeline is a careful, faithful implementation of `docs/EXERCISE_IMPORT.md`.
Sentinel handling, difficulty/laterality/mechanics enum mapping, modality
derivation order, dedupe matching order, dry-run parity, and the transaction
boundary are all correct and match the doc exactly — verified against both the
fixture and the real 3,240-row dataset. The five documented deviations in the
plan's Revision Log all check out against the actual diffs.

The one real defect is a **data-quality bug in the muscle taxonomy**, caused by
a "first occurrence wins" rule that the doc itself specifies — it's spec-
compliant code producing spec-flawed data, confirmed empirically against the
live import, not hypothetically. The second-most-valuable finding is a test
coverage gap: nothing in the suite would fail if the join-row-clearing logic on
update were deleted for four of five affected tables, and nothing asserts the
muscle parent-child links are ever set correctly at all.

## Blockers

### 1. Muscle taxonomy: "first occurrence wins" region assignment produces anatomically wrong parents for real muscles

`src/server/imports/exercise-database/importer.ts:292-307` (per-row region
capture) and `:374-386` (second-pass re-parenting, guarded by
`sql`"parent_id" is null``).

Per `docs/EXERCISE_IMPORT.md`'s column mapping (G/H/I): "set `muscles.region` =
this row's column-F value **when the muscle is first created**." The code does
exactly this. The problem: column F ("Target Muscle Group") describes the
_exercise's_ primary focus, not the anatomical category of every muscle listed
as a secondary/tertiary mover in that same row. A muscle that is the prime
mover in 1,000+ rows under its correct group can still get permanently parented
to the wrong group if a single row lists it as a secondary/tertiary mover under
a different group and that row happens to sort earlier in the sheet.

**Verified against the live `cyclefit` DB** (not a fixture) — 9 of 41 parented
muscles (22%) disagree with their own majority target-group:

| muscle            | assigned parent | majority group (by occurrence count) |
| ----------------- | --------------- | ------------------------------------ |
| Gluteus Maximus   | Glutes          | Quadriceps (3,801)                   |
| Biceps Femoris    | Glutes          | Quadriceps (1,416)                   |
| Adductor Magnus   | Adductors       | Quadriceps (1,299)                   |
| Anterior Deltoids | **Abdominals**  | Shoulders (1,083)                    |
| Triceps Brachii   | **Chest**       | Shoulders (663)                      |
| Latissimus Dorsi  | **Abdominals**  | Back (525)                           |
| Gluteus Medius    | Glutes          | Hip Flexors (135)                    |
| Gluteus Minimus   | Glutes          | Shoulders (78)                       |
| Rhomboids         | Trapezius       | Back (63)                            |

`Anterior Deltoids` and `Latissimus Dorsi` under `Abdominals`, and
`Triceps Brachii` under `Chest`, are not defensible groupings by any reading —
they're an artifact of row 23 ("Parallette Mountain Climber", target group
Abdominals) happening to be the first row in the sheet that mentions
"Anterior Deltoids" at all, against 1,083 rows that correctly associate it with
Shoulders.

**Failure scenario**: Slice B's planned muscle-group filter
(`docs/EXERCISE_IMPORT.md`/phase file "Library filters") will put deltoid,
lat, and hamstring/quad exercises in the wrong filter bucket for a real user
browsing the library.

**Why this is stuck, not self-healing**: the re-parenting guard
(`sql`"parent_id" is null``) means once a muscle's `parent_id` is set wrong on
one run, no future re-import will ever correct it — the guard exists to
protect a hand-curated correction, but it equally protects a wrong
first-occurrence one.

**This is a documented decision, not an implementation bug** — flagging per
the project's own rule that a user decision needs options, not a unilateral
reversal. Options:

1. Change the derivation to majority-vote (count target-group occurrences per
   muscle name across the whole file before assigning `region`, instead of
   first-occurrence) — fixable purely in `upsertTaxonomies` before the next
   import, no doc contradiction since the doc doesn't actually mandate
   "first" over "most common," it just says "when first created" (ambiguous
   about which occurrence "wins" if inconsistent).
2. Decouple `muscles.parentId` from per-row target-group entirely and hand-
   curate the taxonomy tree once (57 muscles is a short list to eyeball).
3. Ship as-is and let it surface as a Slice B bug-fix, with a one-time
   `UPDATE muscles SET parent_id = ...` remediation script for the 9 rows
   above (and any others a majority-vote query turns up) before filter UI
   ships.

**Minimal fix** (if option 1): before the muscleSpecs loop, build
`muscle name → region → count`, then pick the modal region per muscle instead
of first-seen.

## Should-Fix

### 2. Test suite cannot detect a deleted `clearJoinRows` call for 4 of 5 affected tables, and never asserts muscle parenting at all

`tests/integration/exercise-import.test.ts:366-388` ("updates only the rows a
revised workbook actually changed") is the only test that exercises the update
path, and `buildRevisedFixtureWorkbook` (`tests/fixtures/exercise-workbook.ts:294-302`)
only changes `difficulty`/`posture` (scalar `exercises` columns) — never a
muscle, equipment, pattern, plane, or media assignment.

Consequence: for `exercise_muscles`/`exercise_equipment`/
`exercise_movement_patterns`/`exercise_planes` (all PK'd on the full tuple and
inserted with `.onConflictDoNothing()`), deleting the entire
`clearJoinRows(...)` call at `importer.ts:865` would be **completely
invisible** to the suite — the re-insert of the same tuples would just no-op
against the pre-existing rows.

For `exercise_media` specifically it's worse: that insert
(`importer.ts:600-602`) has **no** `onConflictDoNothing` and the table has no
uniqueness constraint beyond `id`. If `clearJoinRows`'s media-deletion
(`importer.ts:413-421`) were deleted, re-importing the (unchanged-media)
Bench Press row on the "revised" run would silently **double** its media rows
(4 instead of 2) — and no test would fail, because
`tests/integration/exercise-import.test.ts:156-187` ("stores hyperlink
targets as media...") only checks media state after the _first_ import, never
after the update run.

Separately, `muscles.parentId` is asserted nowhere in either test file (only
the pre-persistence `NormalizedMuscle.region` shape is checked, in
`tests/unit/exercise-import-normalization.test.ts:220-236`) — the entire
"second pass: link specific muscles to broad group" logic in
`importer.ts:374-386` could be deleted outright and the suite would stay green.

**Minimal fix**: extend `buildRevisedFixtureWorkbook` (or add a sibling
fixture) to also change a muscle/equipment/media value on an already-imported
row, and add assertions on: post-update `exercise_media` row count for that
exercise, post-update `exercise_muscles` set for that exercise, and at least
one `muscles.parentId` value after a real (non-dry) import.

### 3. Muscle/equipment/movement-pattern upserts use bare `.onConflictDoNothing()` — a future slug collision silently drops the link, not just the row

`importer.ts:329-332` (muscles), `:334-340` (equipment), `:342-348`
(movement patterns). Each table has two independent unique constraints
(`name`, `slug` — see `drizzle/0002_m1_exercise_knowledge_base.sql:20-21`,
`128-129`, `139-140`). `ON CONFLICT DO NOTHING` with no target arbitrates
against _any_ unique/exclusion violation on the table, so a future two
different names that happen to `slugify()` to the same string (verified
absent in v2.9 per the phase revision log, but not structurally prevented)
would: (a) fail to insert the second name at all, and (b) since
`writeExerciseRows` does `taxonomies.muscles.get(muscle.name)` and skips the
link silently when `undefined` (`importer.ts:514-515`, `521-522`,
`533-534`), that exercise's link to the colliding muscle/equipment/pattern is
**dropped with zero warning** — not recorded anywhere in
`exercise_import_records.warnings` or the report. This is exactly the
"silently dropping links" failure mode the design should avoid; it currently
degrades silently rather than crashing, which is the worse of the two options
listed in the review brief.

**Minimal fix**: target the conflict explicitly on `name`
(`.onConflictDoNothing({ target: schema.muscles.name })`), so a slug
collision surfaces as a real (uncaught) unique-constraint error on `slug`
instead of a silent no-op — turning "silently wrong" into "loudly wrong,"
which is the same trade-off the pipeline already makes everywhere else
(hard-fail on header mismatch, warn-and-null on row-level enum violations).

## Nits

- `importer.ts:817` — `const transaction = tx as unknown as ImporterDatabase;`
  is a genuine type-system lie (`PgTransaction` is not a `NodePgDatabase`), but
  I traced every call site that receives it
  (`loadExistingIndex`/`loadPreviousSignatures`/`findSource`/`ensureSource`/
  `upsertTaxonomies`/`clearJoinRows`/`writeExerciseRows`/`writeImportRecords`)
  and all of them only use query-builder methods (`select`/`insert`/`update`/
  `delete`) that both types share — every write goes through this same `tx`
  object, so nothing escapes the transaction. Still, prefer a shared
  structural type (e.g. `Pick<NodePgDatabase<typeof schema>, "select" |
"insert" | "update" | "delete">`) over `as unknown as` so a real future
  incompatibility (e.g. someone calling `.transaction()` on it) would be a
  type error instead of a runtime surprise.
- `importer.ts:698-706` — the "Already imported from this source... and
  unchanged" note is pushed into `warnings` (and thus into
  `totalWarnings`/`warningsSample`) for every unchanged row on every re-run.
  On an idempotent re-run of the full 3,240-row file this is 3,240 "warnings"
  competing for the report's 50-slot `warningsSample`
  (`report.ts:26,70`) ahead of any real enum-violation warning that happens to
  sort later by row number — the summary a human actually reads
  (`scripts/import-exercises.ts:79-89`, "value warnings by field") is
  unaffected since that's keyed off `enumViolations` (which correctly
  excludes `value: null` warnings), but `warningsSample` could fill with
  boilerplate. Consider moving this note out of `warnings` since `status`
  already carries the same information.
- `importer.ts:808` — the idempotency-refusal path reuses
  `headerFailureReport([], ...)`, producing `report.headerDiff = []` for a
  refusal that has nothing to do with headers (doc says `headerDiff` should be
  non-null only on an actual header failure). Harmless — this report is never
  persisted for the refused path (`importRunId: null`, no DB write) — but
  worth a dedicated shape if this is ever surfaced beyond the CLI's console
  output.
- Rename-across-versions is unhandled: if the workbook's `Exercise` text for
  an existing row changes between versions, `normalizedAlias`/`slug` both
  change, so `external_references`/`exercises.slug`/`exercise_aliases` all
  miss, and the importer creates a **new** exercise rather than updating the
  old one (old row is orphaned, not deleted). Not a bug against the doc — the
  doc's matching order doesn't claim to handle renames — but worth a one-line
  callout in `EXERCISE_IMPORT.md` so it isn't rediscovered as a surprise.

## Verified Correct (no finding)

- **Column mapping** B..AF: spot-checked every row in the table against
  `parser.ts` (`EXPECTED_HEADERS`/`FIELD_KEYS`) and `normalize.ts` — exact
  match, including the two near-duplicate Arms/Legs headers (positional, not
  name-based, so the collision risk the doc warns about doesn't apply here).
- **Difficulty 8→4 collapse**: `normalize.ts:77-86` matches the doc table
  exactly; exhaustively tested (`tests/unit/...:114-132`).
- **`"None"` vs `"Unsorted*"` sentinels**: confirmed NOT generalized to each
  other — `cleanValue` (generic `Unsorted*`→null) runs first, then
  `collectEquipment` (`normalize.ts:245-250`) does its own literal-`"None"`
  check scoped to secondary equipment only. `"Other"`/`"No Load"`/
  `"No Elevation"`/`"No Arms"`/`"No Grip"` all pass through unchanged
  (tested, `tests/unit/...:76-81`).
- **Modality derivation**: rule order (bodyweight before isometric) matches
  the doc, and the pipeline structurally cannot emit `timed`/`distance`/
  `cardio` — no code path assigns them and this is directly tested
  (`modality.test...:267-275`, "never invents a cardio, timed, or distance
  modality").
- **Transaction boundary**: confirmed one transaction wraps the whole non-
  dry run (import_runs insert through the final status update); the unsound
  cast at `importer.ts:817` does not let any write bypass it (see Nits).
- **Dry-run barrier**: `if (!dryRun && sourceId !== null)` correctly gates all
  of `upsertTaxonomies`/`clearJoinRows`/`writeExerciseRows`; verified against
  the real DB (dry run left `exercises`, `muscles`, etc. empty per the
  `import_runs` history I queried) and by the "produces the same per-row
  status and warnings" parity test.
- **Idempotency**: hash-based refusal, `--force` override, and the
  `external_references`-first matching order are all correct; verified
  against the real DB's 3-row `import_runs` history (dry / real / forced
  re-run with `rows_created=0, rows_skipped=3242` on the third), matching the
  revision log's claim exactly.
- **PK shapes vs DATA_MODEL**: `exercise_movement_patterns` PK
  `(exercise_id, movement_pattern_id)` with separate `rank`, and
  `exercise_planes` PK `(exercise_id, plane)` with separate `rank` — both
  exact matches (`exercises.ts:236-265`, migration SQL lines 56-61/70-75).
  Dedupe-before-insert guards in `normalize.ts` (`collectMovementPatterns`
  dedupes by name, `collectPlanes` dedupes by plane value) are sufficient to
  prevent a PK violation from a single row naming the same pattern/plane
  twice.
- **Batch parameter limits**: widest insert is `exercise_media` at 7 columns
  × `JOIN_CHUNK=2000` = 14,000 params; the `exercises` create batch is 17
  columns × `EXERCISE_CHUNK=500` = 8,500. Both comfortably under Postgres'
  65,535 bound-parameter ceiling.
- **No M0 regression**: `auth.ts`/`profile.ts` diffs are exclusively `.ts`
  import-extension additions (`git diff` confirms zero behavioral change);
  migration `0002` is 100% `CREATE TYPE`/`CREATE TABLE`/`ALTER TABLE ... ADD
CONSTRAINT`/`CREATE INDEX` — no `ALTER`/`DROP` touching any M0 table.
- **`ENABLE_AI=false`**: none of `parser.ts`/`normalize.ts`/`modality.ts`/
  `dedupe.ts`/`importer.ts`/`report.ts` import anything AI/embedding-related —
  structurally impossible for this pipeline to touch the AI gateway.
- **`pnpm typecheck`** and **`pnpm lint`**: both clean, run independently by
  me against current `HEAD`.
- Real-workbook numbers in the live `cyclefit` DB match the revision log
  exactly: 3,240 exercises, 57 muscles / 39 equipment / 40 movement patterns,
  3 `import_runs` rows (dry-run, real, forced-reimport) with matching
  created/skipped counts.

## Metrics

- Lint issues: 0
- Type errors: 0
- Test-quality gaps found: 2 (see Should-Fix #2) — both are real "test that
  cannot fail" cases, not stylistic nitpicks.

## Unresolved Questions

1. Muscle taxonomy fix (Blocker #1): majority-vote derivation, hand-curation,
   or ship-and-remediate later — needs an owner decision, not something I
   should pick unilaterally.
2. Whether the rename-across-versions gap (Nit) is worth a doc callout now or
   can wait until it's actually hit by a workbook version bump.

Status: DONE_WITH_CONCERNS
Summary: Slice A's pipeline correctly implements the documented import
contract and all stated acceptance criteria pass against the real 3,240-row
dataset, but the muscle taxonomy's "first occurrence wins" region derivation
(itself spec-compliant) produces verifiably wrong anatomical parents for 9
muscles in the live DB, and the test suite has a real gap around join-row
clearing on update and muscle parenting that would let regressions in that
exact area through silently.
Concerns/Blockers: Blocker #1 (muscle taxonomy) needs a decision before Slice
B ships muscle-group filtering on top of this data.
