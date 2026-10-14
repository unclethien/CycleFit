import "server-only";
import { sql, type SQL } from "drizzle-orm";

/**
 * The completed sets a session holds, as a correlated subquery over the
 * `workout_sessions` row of the query it sits in.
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
    select count(*)::int from "set_logs" sl
    join "exercise_logs" el on el."id" = sl."exercise_log_id"
    where el."session_id" = "workout_sessions"."id" and sl."completed"
  )`;
}
