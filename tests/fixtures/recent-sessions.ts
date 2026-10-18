import {
  HISTORY_PAGE_SIZE,
  listSessionPage,
  type SessionSummary,
} from "@/server/repositories/session-history";

/** The newest workouts, up to `limit`: the first page of the history list. */
export async function listRecentSessions(
  userId: string,
  limit: number = HISTORY_PAGE_SIZE,
): Promise<SessionSummary[]> {
  const result = await listSessionPage(userId, { limit });
  if (!result.ok) throw new Error("the first page of the history was refused");
  return result.page.sessions;
}
