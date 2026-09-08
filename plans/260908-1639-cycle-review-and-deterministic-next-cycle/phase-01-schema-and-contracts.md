---
title: "Phase 1: Schema and contracts"
status: completed
---

# Phase 1: Schema and contracts

## Overview

One additive migration with the four tables, the Drizzle schema module, and
the shared TypeScript/zod contract every later phase codes against. Serial:
nothing else starts until this lands, so no two agents ever generate a
migration.

## Requirements

- Tables, per `docs/DATA_MODEL.md` "progression & records" and "cycle review &
  allowed actions", minus `progression_decisions`:
  - `personal_records`: id, user_id, exercise_id, category enum
    (`highest_load`, `highest_e1rm`, `most_reps_at_load`, `longest_duration`,
    `longest_distance`, `fastest_pace`), value numeric(8,2), secondary_value
    numeric(8,2) null, set_log_id FK (cascade), achieved_at, created_at.
    Unique (user_id, exercise_id, category): the row is the current best and
    is replaced when beaten. Index on set_log_id.
  - `estimated_1rms`: id, user_id, exercise_id, set_log_id FK (cascade,
    unique), formula enum (`epley`, `brzycki`), value_kg numeric(6,2),
    calculated_at. One row per qualifying completed working set.
  - `cycle_reviews`: id, cycle_id FK unique (cascade), user_id, schema_version
    int, computed_at, adherence_pct numeric(5,2), set_completion_pct
    numeric(5,2), metrics jsonb.
  - `allowed_actions`: id, cycle_review_id FK (cascade), action enum with the
    thirteen spec §16 names, scope enum (`exercise`, `workout_day`, `cycle`),
    exercise_id FK null, workout_day_id FK null (set null), current jsonb,
    proposed jsonb, reason_code text, explanation text, blocked bool,
    blocking_reasons jsonb, position int, created_at. Index on
    cycle_review_id.
- `plan_drafts.cycle_review_id` already exists untyped; add the FK to
  `cycle_reviews` only if Drizzle can express it additively without touching
  the column (it can: a new constraint). If the generated SQL alters the
  column itself, leave the FK out and say so.
- Contract module `src/lib/reviews/contract.ts` (zod, shared by server and
  client): `reviewMetricsSchema` (the versioned envelope, `schemaVersion: 1`),
  `allowedActionViewSchema`, `cycleReviewViewSchema`, `reviewEligibilitySchema`
  and the `REASON_CODES` tuple. Shapes:

```ts
type ReviewExerciseMetrics = {
  exerciseId: string;
  name: string;
  modality: string;
  sessions: number; // completed sessions containing it
  plannedSets: number;
  completedSets: number;
  status: "first" | "up" | "hold" | "deload" | "off" | "pain";
  stallCount: number;
  trend: {
    metric: "e1rm" | "load" | "duration" | "reps" | null;
    first: number | null;
    last: number | null;
    unit: "kg" | "s" | "reps" | null;
  };
  avgRir: number | null; // RPE converted to RIR
  painSessions: number;
  why: readonly [string, ...(string | number)[]] | null; // engine template
};
type ReviewMetrics = {
  schemaVersion: 1;
  window: { startsOn: string; endsOn: string; timeZone: string };
  scheduledWorkouts: number;
  completedWorkouts: number;
  abandonedWorkouts: number;
  plannedSets: number;
  completedSets: number;
  exercises: ReviewExerciseMetrics[];
  stalls: string[]; // exerciseIds with stallCount >= policy's deload threshold
  painExercises: string[];
  records: number; // personal_records achieved inside the window
  missingData: ("effort" | "load" | "checkins")[];
};
type AllowedActionView = {
  id: string;
  action: AllowedActionKind;
  scope: "exercise" | "workout_day" | "cycle";
  exerciseId: string | null;
  workoutDayId: string | null;
  current: unknown;
  proposed: unknown;
  reasonCode: ReasonCode;
  explanation: string;
  blocked: boolean;
  blockingReasons: { reasonCode: ReasonCode; explanation: string }[];
};
type CycleReviewView = {
  id: string;
  cycleId: string;
  computedAt: string;
  schemaVersion: number;
  adherencePct: number;
  setCompletionPct: number;
  metrics: ReviewMetrics;
  actions: AllowedActionView[];
  stale: boolean;
};
type ReviewEligibility =
  | { status: "open"; endsOn: string; today: string } // window not closed
  | { status: "ended" } // closed, not yet reviewed
  | { status: "reviewed"; reviewId: string; stale: boolean }
  | { status: "archived" }; // reset cycles get none
```

- Reason codes (fixed here so phase 2's templates and phase 4's copy agree):
  `every_set_hit`, `amrap_beat_target`, `top_of_range`, `held_full_time`,
  `rep_climb`, `missed_target`, `stalled`, `deload_due`, `pain_reported`,
  `insufficient_history`, `progression_off`, `bodyweight_max_sets`,
  `workout_never_done`, `workouts_ran_long`, `soreness_high`,
  `rep_range_unchanged`, `no_change_needed`, `inspiration_pipeline_absent`,
  `keep_structure`.

## Implementation Steps

1. Read `docs/DATA_MODEL.md` §M3, `src/server/db/schema/{workouts,ai,columns}.ts`
   and migration `0016` for conventions; `drizzle.config.*` for the generate
   command. Read the Next.js and Drizzle guides only as needed.
2. Add `src/server/db/schema/reviews.ts` (enums, four tables, relations),
   export from `schema/index.ts`.
3. `pnpm db:generate` → `drizzle/0017_records-and-cycle-reviews.sql`; read the
   SQL and confirm it only creates (no ALTER of existing tables beyond the
   optional FK constraint on `plan_drafts.cycle_review_id`).
4. Write the contract module with zod schemas and inferred types; unit test
   that the envelope parses a fixture and rejects a wrong `schemaVersion`.
5. The controller (not the agent) backs up and migrates the three local
   databases; `tests/integration/workout-schema-constraints.test.ts` gains a
   case that the unique (user, exercise, category) record index holds.

## Todo

- [x] `schema/reviews.ts` with the four tables and enums; exported.
- [x] Migration `0017` generated, read, additive only.
- [x] `src/lib/reviews/contract.ts` with schemas, types and `REASON_CODES`; unit test.
- [x] Databases backed up and migrated by the controller (dev, test, e2e).

## Success Criteria

- `pnpm typecheck`, `pnpm lint`, unit project green; the migration applies to
  an empty database and to the dev database after backup.
- No existing table or column is altered.

## Checkpoint 2026-09-08

Landed as one migration (`drizzle/0017_records-and-cycle-reviews.sql`): four
enums, four tables, three indexes, eleven constraints on the new tables and the
single `ADD CONSTRAINT` on `plan_drafts.cycle_review_id`; no existing column
altered. Dev database dumped to `backups/cyclefit-dev-pre-0017-*.dump`
(verified with `pg_restore --list`), then dev, test and e2e migrated to 18
entries. Contract at `src/lib/reviews/contract.ts`; unit suite 148 files /
1911 tests; the record uniqueness case passes in
`tests/integration/workout-schema-constraints.test.ts`. Report:
`plans/reports/fullstack-260908-phase-1-schema-and-contract.md`. Open:
`AllowedAction.kind` in the planning contract stays `string` because a
gateway test fixture uses kinds outside the thirteen; DATA_MODEL amendments
belong to phase 4.
