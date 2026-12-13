import "server-only";
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import type { TransactionRunner } from "@/server/db/client";
import { workoutSessions } from "@/server/db/schema";

/**
 * The completed sets a session holds, as a correlated subquery over the
 * `workout_sessions` row of the query it sits in.
 *
 * Counted by the rule `setTally` applies in the browser (PRODUCT_SPEC
 * "Counting sets"): a set is its exercise log and set number, so a one-sided
 * set's two side rows are one set, and it counts once both are completed.
 * History reads this, so it shows the number the finish sheet showed.
 *
 * One definition for every server read that has to decide whether a session
 * counts as trained (`countsAsTrained`), so the plan controls, the coach's view
 * of the plan and the delete check cannot disagree about a discarded workout.
 *
 * The outer table is named literally rather than interpolated: Drizzle drops the
 * table qualifier from a column inside a single-table select, and an unqualified
 * `id` here would be ambiguous against the two inner tables.
 */
export function completedSetCount(): SQL<number> {
  return sql<number>`(
    select count(*)::int from (
      select 1 from "set_logs" sl
      join "exercise_logs" el on el."id" = sl."exercise_log_id"
      where el."session_id" = "workout_sessions"."id"
      group by sl."exercise_log_id", sl."set_number"
      having bool_and(sl."completed")
    ) done_sets
  )`;
}

/**
 * Every session of a cycle, with the sets it completed, in id order: what the
 * plan controls fingerprint and what the missed-day offer reads to tell a day
 * the user trained from one they did not. The order is part of the fingerprint.
 */
export async function findCycleSessionStates(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
): Promise<
  { id: string; workoutDayId: string | null; status: string; completedSets: number }[]
> {
  return tx
    .select({
      id: workoutSessions.id,
      workoutDayId: workoutSessions.workoutDayId,
      status: workoutSessions.status,
      completedSets: completedSetCount(),
    })
    .from(workoutSessions)
    .where(
      and(eq(workoutSessions.cycleId, cycleId), eq(workoutSessions.userId, userId)),
    )
    .orderBy(asc(workoutSessions.id));
}
