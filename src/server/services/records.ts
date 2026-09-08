import { and, eq, inArray } from "drizzle-orm";

// Type-only on purpose: `../db/client.ts` imports `server-only` and the
// validated app environment, and this module runs under plain Node from
// `scripts/backfill-records.ts`. A type import is erased before Node resolves
// anything, so the script and the request path can share one handle type.
import type { TransactionRunner } from "../db/client.ts";
import { estimated1rms, personalRecords } from "../db/schema/reviews.ts";
import { exerciseLogs, setLogs, workoutSessions } from "../db/schema/workouts.ts";
import { estimateSetE1rm, type RecordSet } from "../../domain/records/e1rm.ts";
import {
  beats,
  recordCandidates,
  recordModeFor,
  type RecordCandidate,
} from "../../domain/records/prs.ts";

/**
 * Personal records and estimated one-rep maxes, written when a workout
 * finishes.
 *
 * Called from `finishSession` inside the same transaction that closes the
 * session (`src/server/repositories/sessions.ts`), so a finished workout and
 * the records it set commit together or not at all. `scripts/backfill-records.ts`
 * calls exactly this function per already-completed session, which is why the
 * whole file is relative-imported, extension-carrying and free of
 * `server-only`: it has to load under Node's type stripping
 * (docs/DECISIONS/0004), the same as `src/server/workouts/ledger-sweep.ts`.
 *
 * Idempotent, in both directions. An estimate is one row per set, keyed by
 * `set_log_id`, so a replayed finish inserts nothing. A record is the current
 * best, replaced only when the session's candidate BEATS it — and a tie does
 * not beat — so running this twice over the same session leaves the same rows
 * with the same timestamps.
 */

export type RefreshedRecords = {
  e1rmsInserted: number;
  recordsUpserted: number;
};

/** One exercise's completed working sets from the session being refreshed. */
type ExercisePerformance = {
  exerciseId: string;
  modality: Parameters<typeof recordModeFor>[0];
  sets: RecordSet[];
};

/**
 * Writes the records and estimates of one completed session.
 *
 * Reads the exercise ACTUALLY performed (`exercise_logs.exercise_id`, which a
 * substitution rewrites) rather than the planned one: a record belongs to the
 * movement that was done. Modality comes from the log's snapshot for the same
 * reason — it is the definition the set was logged and validated against, so a
 * later correction to the exercise cannot retroactively reinterpret a plank as
 * a barbell lift.
 */
export async function refreshSessionRecords(
  tx: TransactionRunner,
  userId: string,
  sessionId: string,
): Promise<RefreshedRecords> {
  const performances = await readPerformances(tx, userId, sessionId);
  if (performances.length === 0) return { e1rmsInserted: 0, recordsUpserted: 0 };

  const e1rmsInserted = await insertEstimates(tx, userId, performances);
  const recordsUpserted = await upsertRecords(tx, userId, performances);

  return { e1rmsInserted, recordsUpserted };
}

async function readPerformances(
  tx: TransactionRunner,
  userId: string,
  sessionId: string,
): Promise<ExercisePerformance[]> {
  const rows = await tx
    .select({
      setLogId: setLogs.id,
      exerciseId: exerciseLogs.exerciseId,
      modality: exerciseLogs.exerciseModalitySnapshot,
      isWarmup: setLogs.isWarmup,
      completed: setLogs.completed,
      setCompletedAt: setLogs.completedAt,
      loadKg: setLogs.loadKg,
      addedLoadKg: setLogs.addedLoadKg,
      assistedLoadKg: setLogs.assistedLoadKg,
      reps: setLogs.reps,
      durationSeconds: setLogs.durationSeconds,
      distanceM: setLogs.distanceM,
      sessionCompletedAt: workoutSessions.completedAt,
      sessionStartedAt: workoutSessions.startedAt,
    })
    .from(setLogs)
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .innerJoin(workoutSessions, eq(workoutSessions.id, exerciseLogs.sessionId))
    .where(
      and(
        eq(workoutSessions.id, sessionId),
        // Ownership is scoped on the read, not assumed from the caller: the
        // records this writes carry a user_id of their own.
        eq(workoutSessions.userId, userId),
        eq(setLogs.completed, true),
        eq(setLogs.isWarmup, false),
      ),
    )
    // Deterministic order, because a tie inside a session is kept by whichever
    // set came first and "first" must not depend on the plan.
    .orderBy(exerciseLogs.exerciseId, setLogs.setNumber, setLogs.id);

  const byExercise = new Map<string, ExercisePerformance>();

  for (const row of rows) {
    const performance = byExercise.get(row.exerciseId) ?? {
      exerciseId: row.exerciseId,
      modality: row.modality,
      sets: [],
    };
    byExercise.set(row.exerciseId, performance);

    performance.sets.push({
      setLogId: row.setLogId,
      isWarmup: row.isWarmup,
      completed: row.completed,
      // A set ticked as part of the opening payload can arrive without its own
      // timestamp; the session's own instants are then the honest answer.
      achievedAt: row.setCompletedAt ?? row.sessionCompletedAt ?? row.sessionStartedAt,
      loadKg: row.loadKg,
      addedLoadKg: row.addedLoadKg,
      assistedLoadKg: row.assistedLoadKg,
      reps: row.reps,
      durationSeconds: row.durationSeconds,
      distanceM: row.distanceM,
    });
  }

  return [...byExercise.values()];
}

/**
 * One estimate per qualifying set, skipping sets that already have one.
 *
 * Every qualifying set is kept, not just the session's best: the estimate
 * series behind the stats screens is a per-set history, and `estimated_1rms`
 * has a unique key on `set_log_id` precisely so it can hold all of them
 * without ever counting one twice.
 */
async function insertEstimates(
  tx: TransactionRunner,
  userId: string,
  performances: readonly ExercisePerformance[],
): Promise<number> {
  const values = performances.flatMap((performance) =>
    recordModeFor(performance.modality) === "reps"
      ? performance.sets.flatMap((set) => {
          const estimate = estimateSetE1rm(set);
          return estimate === null
            ? []
            : [
                {
                  userId,
                  exerciseId: performance.exerciseId,
                  setLogId: set.setLogId,
                  formula: estimate.formula,
                  valueKg: estimate.valueKg.toFixed(2),
                  calculatedAt: new Date(set.achievedAt),
                },
              ];
        })
      : [],
  );

  if (values.length === 0) return 0;

  const inserted = await tx
    .insert(estimated1rms)
    .values(values)
    .onConflictDoNothing({ target: estimated1rms.setLogId })
    .returning({ id: estimated1rms.id });

  return inserted.length;
}

/**
 * Replaces the stored best in every category this session beat.
 *
 * The stored rows are read `FOR UPDATE` before the comparison so the decision
 * cannot be made against a value another transaction is in the middle of
 * changing — a second finish, or the backfill running beside a live one, waits
 * here instead of overwriting with a stale read. Which of the two candidates
 * wins is `beats`, in the domain, and nowhere else.
 */
async function upsertRecords(
  tx: TransactionRunner,
  userId: string,
  performances: readonly ExercisePerformance[],
): Promise<number> {
  const candidates = performances.flatMap((performance) =>
    recordCandidates(performance.modality, performance.sets).map((candidate) => ({
      exerciseId: performance.exerciseId,
      candidate,
    })),
  );

  if (candidates.length === 0) return 0;

  const stored = await readStoredBests(
    tx,
    userId,
    candidates.map((entry) => entry.exerciseId),
  );

  let upserted = 0;

  for (const { exerciseId, candidate } of candidates) {
    const current = stored.get(bestKey(exerciseId, candidate.category));
    if (!beats(current, candidate)) continue;

    await writeRecord(tx, userId, exerciseId, candidate);
    upserted += 1;

    // Keeps a session that offers two candidates in one category — impossible
    // today, cheap to be right about — comparing against what was just written.
    stored.set(bestKey(exerciseId, candidate.category), {
      value: candidate.value,
      secondaryValue: candidate.secondaryValue,
    });
  }

  return upserted;
}

const bestKey = (exerciseId: string, category: RecordCandidate["category"]): string =>
  `${exerciseId}:${category}`;

async function readStoredBests(
  tx: TransactionRunner,
  userId: string,
  exerciseIds: readonly string[],
): Promise<Map<string, { value: number; secondaryValue: number | null }>> {
  const rows = await tx
    .select({
      exerciseId: personalRecords.exerciseId,
      category: personalRecords.category,
      value: personalRecords.value,
      secondaryValue: personalRecords.secondaryValue,
    })
    .from(personalRecords)
    .where(
      and(
        eq(personalRecords.userId, userId),
        inArray(personalRecords.exerciseId, [...new Set(exerciseIds)]),
      ),
    )
    .for("update");

  return new Map(
    rows.map((row) => [
      bestKey(row.exerciseId, row.category),
      {
        value: Number(row.value),
        secondaryValue: row.secondaryValue === null ? null : Number(row.secondaryValue),
      },
    ]),
  );
}

async function writeRecord(
  tx: TransactionRunner,
  userId: string,
  exerciseId: string,
  candidate: RecordCandidate,
): Promise<void> {
  const values = {
    value: candidate.value.toFixed(2),
    secondaryValue:
      candidate.secondaryValue === null ? null : candidate.secondaryValue.toFixed(2),
    setLogId: candidate.setLogId,
    achievedAt: candidate.achievedAt,
  };

  await tx
    .insert(personalRecords)
    .values({ userId, exerciseId, category: candidate.category, ...values })
    // The unique key on (user, exercise, category) is what makes beating a
    // record an update rather than a second row claiming the same title.
    .onConflictDoUpdate({
      target: [
        personalRecords.userId,
        personalRecords.exerciseId,
        personalRecords.category,
      ],
      set: values,
    });
}
