---
phase: 1
title: "Contract, candidate pool, validator, template"
status: pending
priority: P1
effort: "1.5d"
dependencies: []
---

# Phase 1: Contract, candidate pool, validator, template

## Overview

Fix the planner contract to the repo's real shapes, add the PlanDraft Zod
schema, and write the pure planning code every later phase calls: the candidate
pool selection, the first-cycle gate validator, the duration estimator and the
deterministic template. Update `FakeGateway` to the new contract. No route, no
UI, no persistence beyond one read repository.

## Requirements

- Functional:
  - `PlanDraftPayload` v1: `schemaVersion: 1`, `cycleTitle`, `summary`,
    `warnings: string[]`, `days[14]` with `dayOffset` 0-13, `name`, `isRest`,
    `exercises[]`. Each exercise: `exerciseId`, `allowedActionId: string | null`,
    `sets`, `repMin | null`, `repMax | null`, `targetDurationSeconds | null`,
    `targetRir | null`, `targetRpe | null`, `restSeconds`,
    `progressionStrategy` (from `PROGRESSION_STRATEGIES`), `sourceType`
    (`established` only for cycle one), `explanation`.
  - `PlanGenerationInput` gains `candidates: PlanCandidate[]` and a typed
    `profile: PlannerProfile` (goal, experience, availableDays,
    maxWorkoutMinutes, effortScale, noveltyPreference, unitSystem,
    restrictions as `{ description, movementPatternSlug | null }`),
    replacing the untyped `context` record.
  - Candidate pool: active exercises whose primary equipment is in the user's
    set, whose rank-1 pattern and id are not restricted, whose difficulty is
    within the experience ceiling (beginner → beginner; intermediate → up to
    intermediate; advanced → up to advanced; `expert` never for cycle one),
    capped at 12 per pattern ordered by difficulty then name then id.
  - `validateFirstCycle(draft, ctx)` returns either `{ ok: true, plan: CyclePlan }`
    or `{ ok: false, errors: { gate, path, message }[] }`, checking gates 1, 2,
    3, 4, 5, 7, 8, 9 of `docs/AI_SAFETY.md`, and converts to the existing
    `CyclePlan` shape (mints planned-exercise uuids, sets `estimatedMinutes`).
  - `templateFirstCycle(profile, pool, startsOn)` produces a valid draft for
    any pool, emitting warnings instead of failing when a bucket is empty.
  - `estimateDayMinutes(day, candidatesById)`: 3 min warm-up + per exercise
    `sets × (work + rest) / 60`, work = `repMax × 3 s` for rep-based, or
    `targetDurationSeconds` for isometric.
- Non-functional: everything under `src/domain/` is IO-free and imports only
  `src/lib/**` and `src/domain/**`; unit tests run in the `unit` vitest project.

## Architecture

```
src/domain/planning/
  candidate-pool.ts        pattern → bucket map, experience ceiling, per-pattern cap (pure selection over rows)
  estimate-duration.ts
  validate-first-cycle.ts  gates 1,2,3,4,5,7,8,9 + toCyclePlan()
  template-first-cycle.ts  shape by available-day count, week 2 mirrors week 1
src/domain/workouts/
  planned-targets.ts       validatePlannedTargets + CanonicalExercise moved here (pure)
src/server/ai/schemas/plan-draft.ts   planDraftSchema (Zod v1) + planDraftJsonSchema (strict)
src/server/repositories/planning-candidates.ts   findPlanningCandidates(userId) → rows for the pool
```

<!-- Updated: Validation Session 1 - shared slug constant (V2) -->

**Pattern slug source.** `movement_patterns.slug` is `slugify(name)` from the
imported dataset (`src/server/imports/exercise-database/importer.ts:353`); no
repo file lists the real slugs. `src/domain/planning/pattern-slugs.ts`
exports `TEMPLATE_PATTERN_SLUGS` (every slug the bucket map names, grouped
by role). The bucket map, `tests/fixtures/exercise-catalog.ts`
`MOVEMENT_PATTERNS` and `e2e/support/seed-catalog.ts` (Phase 4) all import
it, so fixtures can never drift from the map. Step 4 records a read-only
dev-DB query proving each slug exists in the imported catalog.

**Bucket map** (pattern slug → template role): `horizontal-push`,
`vertical-push` → push; `horizontal-pull`, `vertical-pull` → pull;
`hip-hinge`, `hip-extension`, `hip-dominant` → hinge; `knee-dominant` → knee;
`anti-extension`, `anti-rotational`, `anti-lateral-flexion`, `rotational`,
`spinal-flexion`, `isometric-hold` → core; `loaded-carry`, `locomotion` →
carry; `elbow-flexion`, `elbow-extension`, `shoulder-abduction` → arms;
everything else → `other` (never picked by the template, available to the
model).

**Day templates** (slots in priority order; the estimator drops from the end
until the day fits `maxWorkoutMinutes`):

- Full body (2-3 days): knee, hinge, push, pull, core, arms.
- Upper (4 days, alternating with Lower): push, pull, push, pull, arms, core.
  Lower: knee, hinge, knee, hinge, carry, core.
- Push / Pull / Legs plus (5-7 days): Push = push ×3, arms, core; Pull = pull
  ×3, arms, core; Legs = knee, hinge, knee, hinge, carry; the 4th and later
  days repeat the sequence.

**Sets and reps by experience:** beginner 3 × 8-12; intermediate 3 × 6-10 on
the first two slots and 3 × 10-15 after; advanced 4 × 5-8 on the first two
slots and 3 × 8-12 after. Isometric: 3 × 30 s (beginner) / 45 s / 60 s.
Rest: 120 s first two slots, 75 s after. Effort target: `targetRir = 2` when
`effortScale=rir`, `targetRpe = 8` when `rpe`. Progression strategy by
modality: strength `double_progression`, bodyweight
`repetition_progression`, isometric `time_progression`.

**Scheduling.** Day offset `d` maps to weekday `(startsOn + d).getDay()`; a
day is a workout iff that weekday is in `availableDays`. Week two mirrors week
one. `name` is the template label ("Full body A", "Upper", "Push").

**Gate mapping** in `validateFirstCycle`:

| Gate | Check                                                                                |
| ---- | ------------------------------------------------------------------------------------ |
| 1    | exactly 14 unique offsets 0-13                                                       |
| 2    | every non-rest day's weekday ∈ `availableDays`                                       |
| 3    | every `exerciseId` ∈ `candidatesById` (pool is active by construction)               |
| 4    | candidate's equipment slug ∈ `userEquipmentSlugs`                                    |
| 5    | candidate's pattern ∉ `restrictedPatternSlugs` and id ∉ `restrictedExerciseIds`      |
| 7    | `validatePlannedTargets(candidate, targets)` returns null                            |
| 8    | `cyclePlanSchema.safeParse(toCyclePlan(draft))` succeeds (bounds live there already) |
| 9    | `estimateDayMinutes ≤ maxWorkoutMinutes` for every workout day                       |

Gates 10-13 are not applicable to cycle one (no allowed actions, no
inspiration); gate 14 is structural. The validator states this in a comment
once.

**JSON schema for strict mode.** `planDraftJsonSchema = z.toJSONSchema(planDraftSchema)`
post-processed so every object has `additionalProperties: false` and all
properties listed in `required` (nullable fields stay nullable; nothing is
optional). A unit test asserts both properties recursively.

## Related Code Files

- Create: `src/domain/planning/pattern-slugs.ts`,
  `src/domain/planning/candidate-pool.ts`,
  `src/domain/planning/estimate-duration.ts`,
  `src/domain/planning/validate-first-cycle.ts`,
  `src/domain/planning/template-first-cycle.ts`,
  `src/domain/workouts/planned-targets.ts`,
  `src/server/ai/schemas/plan-draft.ts`,
  `src/server/repositories/planning-candidates.ts`
- Create tests: `tests/unit/plan-draft-schema.test.ts`,
  `tests/unit/candidate-pool.test.ts`, `tests/unit/estimate-duration.test.ts`,
  `tests/unit/validate-first-cycle.test.ts`,
  `tests/unit/template-first-cycle.test.ts`,
  `tests/integration/planning-candidates.test.ts`
- Modify: `src/server/ai/gateway/types.ts` (contract),
  `src/server/ai/gateway/fake-gateway.ts` (emit from `candidates`, 0-13),
  `src/server/services/workout-domain-validation.ts` (re-export the moved
  function and type), `tests/unit/fake-gateway.test.ts`,
  `tests/fixtures/exercise-catalog.ts` (`MOVEMENT_PATTERNS` built from
  `TEMPLATE_PATTERN_SLUGS`; keep `squat` so existing fixture users compile)
- Delete: nothing

## Implementation Steps

1. Move `validatePlannedTargets` and `CanonicalExercise` into
   `src/domain/workouts/planned-targets.ts`; keep the old module re-exporting
   them so `cycle-activation.ts` and any other caller compile unchanged. Run
   the unit project.
2. Rewrite the planner section of `types.ts`: `PlanCandidate`,
   `PlannerProfile`, new `PlanDraftExercise`, `PlanDraftDay` (`dayOffset`),
   `PlanDraftPayload` (`schemaVersion`, `warnings`), `PlanGenerationInput`
   (`candidates`, `profile`). Keep `AllowedAction` and `cycleReviewId` for
   later cycles. Fix every compile error the rename surfaces (expected:
   `fake-gateway.ts` and its test only).
3. Write `src/server/ai/schemas/plan-draft.ts`: `planDraftSchema` mirroring
   the type exactly (`z.int()` ranges reuse the bounds from
   `src/lib/cycles/plan-input.ts`; import the constants, do not copy the
   numbers), `PLAN_DRAFT_SCHEMA_VERSION = 1`, `planDraftJsonSchema`. Test: a
   valid fixture parses; `dayOffset: 14` fails; extra property fails; strict
   post-processing holds recursively.
4. Write `pattern-slugs.ts` (`TEMPLATE_PATTERN_SLUGS`) and `candidate-pool.ts`:
   `bucketFor(patternSlug)`, `difficultyCeiling(experience)`,
   `selectCandidates(rows, profile)` applying equipment, restriction, difficulty
   and per-pattern cap deterministically. Test each filter and the cap, and
   that every slug in the map is in the constant. Run one read-only query
   against the dev database (`select slug from movement_patterns where slug in
(...)`) and record the slugs found and missing in the phase notes; a
   missing slug means the map is wrong, not the catalog.
5. Write `planning-candidates.ts`: one query joining `exercises`,
   `exercise_movement_patterns` (rank 1), `exercise_equipment` (primary),
   `equipment`, `movement_patterns`, `user_equipment`, active
   `movement_restrictions`; returns `PlanCandidateRow[]` plus the user's
   equipment slugs and restricted pattern slugs / exercise ids, then applies
   `selectCandidates`. Integration test against the fixture catalog: a user
   with one equipment item only sees that equipment; a pattern restriction
   removes its exercises; a beginner never sees `advanced`.
6. Write `estimate-duration.ts` with the formula above. Test one rep-based
   and one isometric day.
7. Write `validate-first-cycle.ts` with `toCyclePlan` and the gate table.
   Tests: one fixture per gate that violates only that gate and asserts the
   gate id in the error; a clean fixture returns a `CyclePlan` that
   `cyclePlanSchema` accepts with 14 days.
8. Write `template-first-cycle.ts`. Tests: shapes for 2, 3, 4, 5, 6, 7
   available days; days only on available weekdays; week two equals week one;
   every id from the pool; `validateFirstCycle` accepts every output; a pool
   missing the `carry` bucket yields a warning and no crash; identical input
   twice is deep-equal; a 20-minute budget trims slots and still validates.
9. Rewrite `FakeGateway.generateWorkoutPlan` to call `templateFirstCycle`
   when `cycleReviewId` is null (the fake is then deterministic and valid by
   construction) and keep the round-robin allowed-action behaviour for later
   cycles with `dayOffset` 0-13. Update `tests/unit/fake-gateway.test.ts`.
10. `pnpm verify`. Commit: `feat(planning): add the first-cycle contract,
candidate pool, gates and template`.

## Success Criteria

- [ ] `types.ts` has no `dayIndex`; `allowedActionId` is nullable; `PlanDraftPayload`
      carries `schemaVersion` and `warnings`.
- [ ] `planDraftJsonSchema` is strict-mode compatible (test).
- [ ] Every gate 1, 2, 3, 4, 5, 7, 8, 9 has a rejecting fixture test naming it.
- [ ] Template shape tests for 2 to 7 days pass; every template output passes
      the validator; output is deterministic.
- [ ] `findPlanningCandidates` integration test proves equipment, restriction
      and difficulty filtering.
- [ ] `FakeGateway` first-cycle output passes `validateFirstCycle`.
- [ ] `pnpm verify` green; no file under `src/domain/` imports from
      `src/server/`.

## Risk Assessment

- **Strict-mode schema drift.** If `z.toJSONSchema` output changes shape with
  a Zod upgrade, the recursive test fails first. Response: fix the
  post-processor.
- **Pattern slugs in the bucket map go stale** if the catalog import renames
  a pattern. The repo cannot prove the real slugs (the importer mints them).
  Signal: the recorded dev-DB query in step 4 lists a missing slug, or a
  template day comes out empty for a fully equipped user. Response: adjust
  `TEMPLATE_PATTERN_SLUGS`; the fixture and e2e seed follow automatically.
  <!-- Updated: Validation Session 1 - V2 -->

**Sequencing note (Validation Session 1, V3):** cook order is 1, 2, 4, 3.

- **Moving `validatePlannedTargets`** touches activation. Mitigation: pure
  move with re-export; activation's integration tests are unchanged.
