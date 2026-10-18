import "server-only";
import { db, type TransactionRunner } from "@/server/db/client";

import {
  findPreviousPerformance,
  type PreviousSetRow,
} from "@/server/repositories/session-reads";

/**
 * What the same exercise looked like last time (PRODUCT_SPEC §13 prefill).
 *
 * Grouped per exercise so the logger and the offline snapshot can both look one
 * up by id. Embedded into the snapshot rather than fetched on demand
 * (OFFLINE_SYNC.md §2) — in an offline cold start there is nothing to fetch it
 * from, and a prefill that only works with a connection is not a prefill for a
 * gym with no internet.
 */

export type PreviousPerformanceSet = {
  setNumber: number;
  side: PreviousSetRow["side"];
  isWarmup: boolean;
  loadKg: string | null;
  addedLoadKg: string | null;
  assistedLoadKg: string | null;
  bodyweightKg: string | null;
  reps: number | null;
  durationSeconds: number | null;
  distanceM: string | null;
  speedKmh: string | null;
  inclinePct: string | null;
  rir: number | null;
  rpe: string | null;
  effortScale: PreviousSetRow["effortScale"];
  entryUnit: PreviousSetRow["entryUnit"];
};

export type PreviousPerformance = {
  exerciseId: string;
  sessionId: string;
  /** ISO instant, so the client can say "last Tuesday" without a Date here. */
  performedAt: string;
  sets: PreviousPerformanceSet[];
};

/**
 * Previous performance for each of `exerciseIds`, keyed by exercise id.
 *
 * Exercises with no completed history are simply absent rather than present
 * with an empty set list — "never done this" and "did this and logged nothing"
 * are different things, and the logger prefills only from the second.
 */
export async function getPreviousPerformance(
  userId: string,
  exerciseIds: string[],
  tx: TransactionRunner = db,
): Promise<Map<string, PreviousPerformance>> {
  const rows = await findPreviousPerformance(userId, [...new Set(exerciseIds)], tx);
  const byExercise = new Map<string, PreviousPerformance>();

  for (const row of rows) {
    const existing = byExercise.get(row.exerciseId);
    const set: PreviousPerformanceSet = {
      setNumber: row.setNumber,
      side: row.side,
      isWarmup: row.isWarmup,
      loadKg: row.loadKg,
      addedLoadKg: row.addedLoadKg,
      assistedLoadKg: row.assistedLoadKg,
      bodyweightKg: row.bodyweightKg,
      reps: row.reps,
      durationSeconds: row.durationSeconds,
      distanceM: row.distanceM,
      speedKmh: row.speedKmh,
      inclinePct: row.inclinePct,
      rir: row.rir,
      rpe: row.rpe,
      effortScale: row.effortScale,
      entryUnit: row.entryUnit,
    };

    if (existing) {
      existing.sets.push(set);
      continue;
    }

    byExercise.set(row.exerciseId, {
      exerciseId: row.exerciseId,
      sessionId: row.sessionId,
      performedAt: row.startedAt.toISOString(),
      sets: [set],
    });
  }

  return byExercise;
}
