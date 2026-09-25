import { and, eq, inArray, sql } from "drizzle-orm";

// Type-only on purpose: `../db/client.ts` imports `server-only` and the
// validated app environment, and this module runs under plain Node from
// `scripts/backfill-records.ts`. A type import is erased before Node resolves
// anything, so the script and the request path can share one handle type.
import type { TransactionRunner } from "../db/client.ts";
import { bindBatches, insertBatches } from "../db/bind-batches.ts";
import { estimated1rms, personalRecords } from "../db/schema/reviews.ts";
import { exerciseLogs, setLogs, workoutSessions } from "../db/schema/workouts.ts";
import { estimateSetE1rm, type RecordSet } from "../../domain/records/e1rm.ts";
import {
  beats,
  recordCandidates,
  recordModeFor,
  type RecordBest,
  type RecordCandidate,
  type RecordCategory,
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
 * An import upload or an answered name refreshes every workout it wrote in one
 * call, `refreshRecordsForSessions`, with the same result.
 *
 * Idempotent, in both directions. An estimate is one row per set, keyed by
 * `set_log_id`, so a replayed finish inserts nothing. A record is the current
 * best, replaced only when the session's candidate BEATS it — and a tie does
 * not beat — so running this twice over the same session leaves the same rows
 * with the same timestamps.
 *
 * Every transaction that writes a person's records takes their records lock
 * (`lockOwnerRecords`) before it touches `personal_records` or
 * `estimated_1rms`: a finish, the backfill, an import upload, an answered name
 * and an import discard. The refresh takes it itself; the import paths take it
 * right after their run row, before anything else (docs/WORKOUT_IMPORT.md
 * "Lock order"). Without it, two such transactions lock the same person's
 * record rows in whatever order their reads and cascades reach them, and
 * Postgres aborts one of them as a deadlock.
 *
 * A discard takes records away — a record's set is deleted with its session —
 * so `recordsHeldByRun` names the slots it is about to vacate and
 * `rebuildVacatedRecords` fills each one again from what remains, with the same
 * `recordCandidates` and `beats` the finish uses.
 */

/**
 * Advisory-lock namespace for one person's records, paired with
 * `hashtext(user_id)` so two people only ever wait on each other through a
 * hash collision. Arbitrary but fixed, and distinct from every other advisory
 * lock this app takes.
 */
export const RECORDS_LOCK_KEY = 8_471_025;

/**
 * Takes this person's records lock for the rest of the transaction.
 *
 * Transaction-scoped, so it is released by the commit or rollback and cannot
 * leak; taking it twice in one transaction is a no-op. Written as a select FROM
 * the lock function because `TransactionRunner` has no `execute`, and a select
 * with no source is never sent to Postgres at all.
 */
export async function lockOwnerRecords(
  tx: TransactionRunner,
  userId: string,
): Promise<void> {
  await tx
    .select({ locked: sql<number>`1` })
    .from(sql`pg_advisory_xact_lock(${RECORDS_LOCK_KEY}, hashtext(${userId}))`);
}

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
 *
 * Takes the owner's records lock first, so a concurrent import write or
 * discard for the same person waits for this one rather than racing it.
 */
export async function refreshSessionRecords(
  tx: TransactionRunner,
  userId: string,
  sessionId: string,
): Promise<RefreshedRecords> {
  return refreshRecordsForSessions(tx, userId, [sessionId]);
}

/**
 * Writes the records and estimates of several completed sessions at once,
 * leaving exactly the rows that refreshing each of them in turn, in the order
 * given, would leave.
 *
 * An import writes thousands of workouts in one transaction under the records
 * lock, and a refresh per workout re-read the sets and the stored bests each
 * time. Here the sets are read once and each session's candidates are folded,
 * session by session, into one map of bests with the same `beats`, so a tie
 * still keeps whichever session came first. The map holds a best as its
 * `numeric(8,2)` column would return it, because that is what the next
 * session's refresh would have compared against. Only each slot's final best
 * is written, and the count is still one per best replaced along the way.
 */
export async function refreshRecordsForSessions(
  tx: TransactionRunner,
  userId: string,
  sessionIds: readonly string[],
): Promise<RefreshedRecords> {
  await lockOwnerRecords(tx, userId);

  const sessions = await readPerformances(tx, userId, [...new Set(sessionIds)]);
  if (sessions.length === 0) return { e1rmsInserted: 0, recordsUpserted: 0 };

  const e1rmsInserted = await insertEstimates(tx, userId, sessions.flat());
  const recordsUpserted = await upsertRecords(tx, userId, sessions);

  return { e1rmsInserted, recordsUpserted };
}

/**
 * Each session's performances, in the order the ids were given; a session
 * with no completed working set is left out.
 */
async function readPerformances(
  tx: TransactionRunner,
  userId: string,
  sessionIds: readonly string[],
): Promise<ExercisePerformance[][]> {
  const bySession = new Map<string, Map<string, ExercisePerformance>>();

  // Three parameters beside the ids: the owner and the two set flags.
  for (const batch of bindBatches(sessionIds, 1, 3)) {
    const rows = await readPerformanceRows(tx, userId, batch);

    for (const row of rows) {
      const byExercise =
        bySession.get(row.sessionId) ?? new Map<string, ExercisePerformance>();
      bySession.set(row.sessionId, byExercise);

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
        achievedAt:
          row.setCompletedAt ?? row.sessionCompletedAt ?? row.sessionStartedAt,
        loadKg: row.loadKg,
        addedLoadKg: row.addedLoadKg,
        assistedLoadKg: row.assistedLoadKg,
        reps: row.reps,
        durationSeconds: row.durationSeconds,
        distanceM: row.distanceM,
      });
    }
  }

  return sessionIds.flatMap((sessionId) => {
    const byExercise = bySession.get(sessionId);
    return byExercise === undefined ? [] : [[...byExercise.values()]];
  });
}

function readPerformanceRows(
  tx: TransactionRunner,
  userId: string,
  sessionIds: readonly string[],
) {
  return (
    tx
      .select({
        sessionId: workoutSessions.id,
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
          inArray(workoutSessions.id, [...sessionIds]),
          // Ownership is scoped on the read, not assumed from the caller: the
          // records this writes carry a user_id of their own.
          eq(workoutSessions.userId, userId),
          eq(setLogs.completed, true),
          eq(setLogs.isWarmup, false),
        ),
      )
      // Deterministic order, because a tie inside a session is kept by whichever
      // set came first and "first" must not depend on the plan. Each session's
      // rows keep this order among themselves, whichever sessions share the read.
      .orderBy(exerciseLogs.exerciseId, setLogs.setNumber, setLogs.id)
  );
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

  let inserted = 0;

  // Batched because an imported workout can hold more sets than one statement
  // can bind; the transaction still writes them all or none.
  for (const batch of insertBatches(estimated1rms, values)) {
    const rows = await tx
      .insert(estimated1rms)
      .values(batch)
      .onConflictDoNothing({ target: estimated1rms.setLogId })
      .returning({ id: estimated1rms.id });
    inserted += rows.length;
  }

  return inserted;
}

/**
 * Replaces the stored best in every category these sessions beat, taking the
 * sessions in order.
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
  sessions: readonly (readonly ExercisePerformance[])[],
): Promise<number> {
  const candidates = sessions.flatMap((performances) =>
    performances.flatMap((performance) =>
      recordCandidates(performance.modality, performance.sets).map((candidate) => ({
        exerciseId: performance.exerciseId,
        candidate,
      })),
    ),
  );

  if (candidates.length === 0) return 0;

  const stored = await readStoredBests(
    tx,
    userId,
    candidates.map((entry) => entry.exerciseId),
  );

  const winners = new Map<string, { exerciseId: string; candidate: RecordCandidate }>();
  let upserted = 0;

  for (const { exerciseId, candidate } of candidates) {
    const key = bestKey(exerciseId, candidate.category);
    if (!beats(stored.get(key), candidate)) continue;

    // A best the column cannot hold is written at once, so Postgres refuses it
    // exactly where writing each session in turn would have, even when a later
    // session goes on to beat it.
    if (!fitsRecordColumn(candidate))
      await writeRecord(tx, userId, exerciseId, candidate);

    stored.set(key, asStored(candidate));
    winners.set(key, { exerciseId, candidate });
    upserted += 1;
  }

  for (const { exerciseId, candidate } of winners.values()) {
    await writeRecord(tx, userId, exerciseId, candidate);
  }

  return upserted;
}

/** Magnitude a `numeric(8,2)` record column refuses. */
const RECORD_COLUMN_LIMIT = 1_000_000;

function fitsRecordColumn(candidate: RecordCandidate): boolean {
  const { value, secondaryValue } = asStored(candidate);
  return (
    Math.abs(value) < RECORD_COLUMN_LIMIT &&
    (secondaryValue === null || Math.abs(secondaryValue) < RECORD_COLUMN_LIMIT)
  );
}

/** A candidate as its row reads back: `writeRecord` stores two decimal places. */
function asStored(candidate: RecordCandidate): RecordBest {
  return {
    value: Number(candidate.value.toFixed(2)),
    secondaryValue:
      candidate.secondaryValue === null
        ? null
        : Number(candidate.secondaryValue.toFixed(2)),
  };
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

/** One standing record's slot: an exercise and a category. */
export type RecordSlot = {
  exerciseId: string;
  category: RecordCategory;
};

/**
 * The records currently held by a set of this person's sessions of this import
 * run.
 *
 * Read before the sessions are deleted, because a record's set cascades it
 * away: afterwards there is nothing left saying which slots were emptied. The
 * caller holds the owner's records lock, so no other transaction can move a
 * record onto or off these sets in between. The sessions are a subquery rather
 * than a list of ids, so the statement binds three parameters however many
 * sessions the run has.
 */
export async function recordsHeldByRun(
  tx: TransactionRunner,
  userId: string,
  runId: string,
): Promise<RecordSlot[]> {
  const runSessions = tx
    .select({ id: workoutSessions.id })
    .from(workoutSessions)
    .where(
      and(eq(workoutSessions.importRunId, runId), eq(workoutSessions.userId, userId)),
    );

  return tx
    .select({
      exerciseId: personalRecords.exerciseId,
      category: personalRecords.category,
    })
    .from(personalRecords)
    .innerJoin(setLogs, eq(setLogs.id, personalRecords.setLogId))
    .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
    .where(
      and(
        eq(personalRecords.userId, userId),
        inArray(exerciseLogs.sessionId, runSessions),
      ),
    )
    .orderBy(personalRecords.exerciseId, personalRecords.category);
}

/**
 * Fills each vacated slot again from the owner's remaining completed history.
 *
 * Bounded by the slots' exercises: it reads the completed, non-warm-up,
 * ticked sets of those exercises only, never the whole history. A slot that is
 * occupied again by the time this runs is left alone — its record is still a
 * best of what remains, and an equal candidate does not replace it. Slots
 * other than the vacated ones are never written, so every surviving record and
 * every estimate keeps its row, its set and its timestamps.
 *
 * Each exercise's sets are grouped by the modality their log snapshotted, the
 * same definition the finish scored them against, and each group's candidates
 * come from `recordCandidates`. Across groups, and within one, the earliest set
 * wins a tie — achieved-at order, then set id — which is what a record set by
 * replaying the history in order would have kept. The rebuilt row carries its
 * set's own id and achieved-at, never the time of the rebuild.
 *
 * The caller holds the owner's records lock, so a finish or an import write
 * for the same person either committed before this read or waits until the
 * transaction ends and then compares against what this wrote.
 */
export async function rebuildVacatedRecords(
  tx: TransactionRunner,
  userId: string,
  vacated: readonly RecordSlot[],
): Promise<number> {
  if (vacated.length === 0) return 0;

  const exerciseIds = [...new Set(vacated.map((slot) => slot.exerciseId))];
  const standing = await readStoredBests(tx, userId, exerciseIds);

  const open = new Set(
    vacated
      .map((slot) => bestKey(slot.exerciseId, slot.category))
      .filter((key) => !standing.has(key)),
  );
  if (open.size === 0) return 0;

  const history = await readHistory(tx, userId, exerciseIds);
  let written = 0;

  for (const { exerciseId, groups, order } of history) {
    const winners = new Map<RecordCategory, RecordCandidate>();

    const candidates = groups
      .flatMap((group) => recordCandidates(group.modality, group.sets))
      .filter((candidate) => open.has(bestKey(exerciseId, candidate.category)))
      .sort((a, b) => (order.get(a.setLogId) ?? 0) - (order.get(b.setLogId) ?? 0));

    for (const candidate of candidates) {
      const current = winners.get(candidate.category);
      if (current === undefined || beats(current, candidate)) {
        winners.set(candidate.category, candidate);
      }
    }

    for (const winner of winners.values()) {
      await writeRecord(tx, userId, exerciseId, winner);
      written += 1;
    }
  }

  return written;
}

type ExerciseHistory = {
  exerciseId: string;
  groups: ExercisePerformance[];
  /** Each set's position in achieved-at order, for breaking ties. */
  order: Map<string, number>;
};

/** One owner's completed working sets of these exercises, oldest first. */
async function readHistory(
  tx: TransactionRunner,
  userId: string,
  exerciseIds: readonly string[],
): Promise<ExerciseHistory[]> {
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
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.status, "completed"),
        inArray(exerciseLogs.exerciseId, [...exerciseIds]),
        eq(setLogs.completed, true),
        eq(setLogs.isWarmup, false),
      ),
    )
    // The instant `readPerformances` credits a set with, at full precision,
    // then the set id so two sets of one instant still have a fixed order.
    .orderBy(
      sql`coalesce(${setLogs.completedAt}, ${workoutSessions.completedAt}, ${workoutSessions.startedAt})`,
      setLogs.id,
    );

  const byExercise = new Map<
    string,
    { groups: Map<string, ExercisePerformance>; order: Map<string, number> }
  >();

  for (const [position, row] of rows.entries()) {
    const entry = byExercise.get(row.exerciseId) ?? {
      groups: new Map<string, ExercisePerformance>(),
      order: new Map<string, number>(),
    };
    byExercise.set(row.exerciseId, entry);

    const group = entry.groups.get(row.modality) ?? {
      exerciseId: row.exerciseId,
      modality: row.modality,
      sets: [],
    };
    entry.groups.set(row.modality, group);
    entry.order.set(row.setLogId, position);

    group.sets.push({
      setLogId: row.setLogId,
      isWarmup: row.isWarmup,
      completed: row.completed,
      achievedAt: row.setCompletedAt ?? row.sessionCompletedAt ?? row.sessionStartedAt,
      loadKg: row.loadKg,
      addedLoadKg: row.addedLoadKg,
      assistedLoadKg: row.assistedLoadKg,
      reps: row.reps,
      durationSeconds: row.durationSeconds,
      distanceM: row.distanceM,
    });
  }

  return [...byExercise.entries()].map(([exerciseId, entry]) => ({
    exerciseId,
    groups: [...entry.groups.values()],
    order: entry.order,
  }));
}
