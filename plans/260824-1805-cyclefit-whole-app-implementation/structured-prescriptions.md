# Structured workout prescriptions

## Outcome and scope

Continue accepted step D4–8 in [planner knowledge](./workout-planner-knowledge.md).
Support generated supersets/circuits and optional per-set reps or duration,
warm-up/working roles and tempo through editor, persistence and offline logger.
Existing saved values and queued operations remain valid; active cycles/history
are never rewritten. No live model calls, initial AI loads, unreviewed numeric
training policies, publication or deployment.

## Reviewed design

- Add optional nullable `plannedSets` to plan exercises and nullable JSONB storage:
  `{ version: 1, items: [{ setNumber, role, reps, durationSeconds, tempo }] }`.
  Roles are `warmup`/`working`; reps or seconds, not both, must be provided.
  Tempo is nullable four-phase text (eccentric/pause/concentric/pause), four digits
  with optional `X` for explosive concentric. It is instruction text, not a
  recorded measurement. No per-set loads.
- Items are ordered contiguous 1-based set numbers and exactly match `sets`.
  At most 20 prescribed sets: the existing 40-row operation cap must also fit
  unilateral left/right pairs without dropping instructions. Existing scalar
  sets bounds are unchanged.
- One shared helper resolves explicit targets. Recorded values win, followed by
  supported progression, then explicit per-set targets, previous performance and
  scalar fallback. Nonuniform sequences or warm-up roles use manual progression
  with an explanation; do not flatten them to one repeated computed target.
- Optional manual input must retain omission. Locked old-client saves preserve
  stored prescriptions by planned row ID + canonical exercise ID, revalidate the
  merged tree and reject conflicts before deletion. Explicit null clears.
- Generated schema v2 includes groups, exercise group references and plannedSets;
  current gateway JSON schema stays fully strict. Readers retain v1 support.
  Generated groups must have same-day references, unique IDs, contiguous members,
  coherent rounds/set counts and bounded rest. Existing manual group acceptance
  and timer semantics remain unchanged.
- Duration estimation shares existing warm-up/rep assumptions; explicit numeric
  tempo sums phases, explosive `X` uses the existing rep-time allowance for its
  unknown phase. Include unilateral work and existing group rest boundaries.
  No invented setup/transition constant; estimates remain approximate.
  Every draft save derives the estimate, including removal of the final group
  or sequence. Computed values use the editor's bound; invalid estimates reject
  the save atomically rather than storing a draft the reader cannot accept.
- New snapshot readers accept old missing fields and degrade unknown planned-set
  versions to scalar fallback. Deploy compatible server/readers before writers.
  Downgrade disables new writers but retains the preserving server/readers and
  column; older binaries cannot safely replace that compatibility floor.

## Source ownership and verification

Core owners: `lib/cycles/plan-input`, `domain/workouts/planned-set-prescription`,
`domain/planning/estimate-duration`; persistence owners: cycle-editor, cycles,
activation, sessions and snapshot; UI owners: cycle editor/settings and logger
set-entry/materialization/row. Generated draft owns its separate strict contract.

- [x] Shared types, validation, precedence and versioned readers
- [x] Additive storage/projections and omission-safe writes
- [x] Generated groups/prescriptions, strict v2 schema and v1 compatibility
- [x] Editor controls, summaries, logger targets/roles/tempo, unchanged recorded values
- [x] Shared duration estimator in generator, template, editor and gates
- [x] Backed-up local migration, focused then full regression tests
- [x] Independent review, docs/plan sync and verification report

## Risks and rollback

Critical risks: dropping an omitted field on whole-tree replacement; allowing
first-cycle nested loads; using one progression result for nonuniform sets;
silently clamping unilateral materialization; old cached snapshots failing parse.
Test those boundaries explicitly. Keep JSONB nullable and do not backfill old
plans. Take new backups of exact local targets before migrations/test resets.
Do not delete queued operations or run a down migration that discards prescriptions.

## Verification evidence

Implemented and verified locally on 2026-09-06. See the
[verification report](./reports/test-260906-1513-structured-prescriptions.md):
1,573 unit/component tests, 501 integration tests, typecheck, lint and webpack
plus Serwist build passed. Independent review's two duration findings were
fixed and rechecked. Default Turbopack remains environment-blocked; no phone,
live AI or deployment verification is claimed. Both local database targets were
backed up before migration. Whole Phase 3 and knowledge/policy gates remain open.
