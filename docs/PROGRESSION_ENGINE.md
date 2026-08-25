# Progression Engine

Deterministic. Pure functions in `src/domain/progression/`. No IO, no AI, no
React. Every decision reproducible from inputs. AI may reword explanations,
never invent decisions.

## Strategy abstraction

```ts
interface ProgressionStrategy {
  readonly key: ProgressionStrategyKey;
  evaluate(ctx: ProgressionContext): ProgressionDecision;
}

type ProgressionContext = {
  exercise: ExerciseSnapshot;            // modality, laterality
  plan: PlannedTargets;                  // sets, repMin/Max, targetLoadKg, targetRir/Rpe, durations
  config: ProgressionConfig;             // strategy-specific, from planned_exercises.progression_config
  history: CompletedExerciseLog[];       // relevant sessions, newest first (completed only)
  painFlagged: boolean;                  // any pain flag on this exercise (recent window)
  bodyweightKg?: number;
  unitSystem: "imperial" | "metric";
};

type ProgressionDecision = {
  decision: "increase_weight" | "increase_repetitions" | "increase_sets" | "increase_duration"
          | "hold" | "deload_weight" | "deload_volume" | "change_rep_range"
          | "blocked_pain" | "insufficient_history";  // vocabulary = allowed_actions.action (spec §56)
  previous: TargetsSnapshot;
  proposed: TargetsSnapshot;
  reasonCode: string;                    // stable, machine-readable
  explanation: string;                   // human sentence, deterministic template
};
```

Persisted to `progression_decisions` (append-only). Registry maps
`planned_exercises.progression_strategy` → implementation.

## Global guards (run before any strategy)

1. **Pain**: painFlagged → `blocked_pain`, no progression, no deload math.
   Reason `PAIN_FLAGGED`. Never encourage training through pain; no diagnosis.
2. **Insufficient history**: fewer completed exposures than
   `config.minHistory` (default 1 for linear, 2 for double) →
   `insufficient_history`, hold targets. Reason `INSUFFICIENT_HISTORY`.
3. **Missed workouts are NOT failures**: only completed sessions enter
   history; absence never counts toward stall.

## Strategies (MVP set)

### manual
Never changes targets. Decision `hold`, reason `MANUAL_STRATEGY`.

### linear
Success = all prescribed sets hit target reps within target RIR/RPE tolerance
(`config.rirTolerance`, default 0). On success: load += increment.
`config.incrementKg` OR `config.incrementLb` (unit-aware; NEVER hardcoded +5;
defaults: upper 2.5 kg / 5 lb, lower 5 kg / 10 lb via config only).
Failure: see stall counting. Reason `LINEAR_ALL_SETS_COMPLETED`.

### double_progression
Rep range repMin–repMax at fixed load. All sets at repMax (within RIR
tolerance) → load += increment, targets restart at
`config.restartRep` (default repMin). Else if any set below repMin → counts
toward stall. Else hold and progress reps. Reasons
`DOUBLE_TOP_OF_RANGE` / `DOUBLE_PROGRESS_WITHIN_RANGE`.

### bodyweight_progression
Ladder (config-ordered, default): increase reps → increase sets (to
`config.maxSets`) → add external load (`added_load_kg` step) → suggest harder
variation (from `exercise_variants` relationship `progression`; emitted as
allowed-action, not auto-applied). Bodyweight ≠ zero load: e1RM/volume math
uses bodyweight_kg × `config.bwFactor` (per-exercise, default 1.0) + added −
assistance. Reason `BW_LADDER_<STEP>`.

### time_progression
duration += `config.incrementSeconds` (default 5 s) on completing target
duration. Never converts duration to fake reps. Cap `config.maxSeconds` → then
allowed-action `harder variation`. Reason `TIME_TARGET_MET`.

### amrap_based
Last set AMRAP; reps ≥ `config.amrapThreshold` → load increment, else hold.
Reason `AMRAP_THRESHOLD_MET` / `AMRAP_BELOW_THRESHOLD`.

### repetition_progression
Fixed load forever, reps climb by `config.repStep`; used for accessories where
load is impractical. Reason `REP_PROGRESSION`.

Future (registry-ready, not built): percentage_based, training_max,
volume_progression, 5_3_1_style, AI_assisted (still constrained to allowed
actions).

## Stall detection

`countConsecutiveFailures(history, isSuccess)` — a failure is a COMPLETED
exposure that missed the strategy's success criterion. Stall when count ≥
`config.stallThreshold` (default 3). Configurable per planned exercise.
Missed/skipped workouts excluded by construction.

## Deload options (on stall)

Engine emits allowed-actions (never auto-applies): reduce load
(`config.deloadPct`, default 10%), reduce volume (−1 set), hold, change rep
range, substitute exercise (variants/similar via KB). Pain overrides: a
pain-flagged exercise gets ONLY `substitute_exercise` / `add_recovery` /
`no_change` options, all others blocked with `blocking_reasons: ["pain_flag"]`.

## Personal records (deterministic)

Categories per modality: highest_load, highest_e1rm, most_reps_at_load
(secondary_value = load), longest_duration, longest_distance, fastest_pace.
Computed at set completion (server-side, on sync) — compare vs `personal_records`,
insert new row on beat, never mutate old rows.

## Estimated 1RM

Only modalities `strength` (and bodyweight with load where meaningful).
Formulas: Epley `w × (1 + r/30)` (default), Brzycki `w × 36/(37 − r)`.
Stored with source set, formula, value, calculated_at. Reps > 12 excluded
(estimation unreliable) — config `e1rmMaxReps`.

## Explanations

Deterministic templates keyed by reasonCode, e.g.
`LINEAR_ALL_SETS_COMPLETED` → "All prescribed sets were completed within the
target RIR. {prev} → {next}." Template table lives in domain; AI fast-model may
reword for tone in UI but reasonCode + canonical text persist.

## Unit handling

All math in kg/seconds/meters. Display conversion at UI edge. Increment configs
accept the user's unit and convert once at plan creation (stored canonical +
entry unit). Rounding to available plate/dumbbell steps is config
(`config.roundingKg` / `roundingLb`), default 2.5 lb / 1.25 kg.

## Test matrix (Vitest, `src/domain/progression/__tests__/`)

- linear: success/failure/tolerance, lb+kg increments, rounding
- double: top-of-range, mid-range, below-min, restart values
- bodyweight: ladder order, BW+load, BW−assistance, variation suggestion
- timed: increment, cap, no-fake-reps invariant
- stall: threshold boundaries, missed-workout exclusion, mixed history
- deload: option generation, pct math, pain override
- guards: pain block, insufficient history, empty history
- PR: every category, tie handling (no new PR on equal)
- e1RM: formulas, rep cutoff, modality exclusion
- explanations: every reasonCode has a template (exhaustiveness test)
