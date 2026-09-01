import type { Metadata } from "next";

import { HistoryList } from "@/features/history/history-list";
import { requirePageUser } from "@/server/auth/middleware";
import { listRecentSessions } from "@/server/repositories/session-history";

export const metadata: Metadata = { title: "History" };

/**
 * `force-dynamic`, unlike `/today` and `/workout`.
 *
 * Those two are precached client shells because an offline cold start has to
 * open them (PWA.md §2). History is explicitly outside the offline scope
 * (PRODUCT_SPEC §14), so it is served from the database on request — and what
 * the offline case costs is the one line `UnsyncedSessions` renders.
 */
export const dynamic = "force-dynamic";

export default async function HistoryPage() {
  const user = await requirePageUser();

  return <HistoryList sessions={await listRecentSessions(user.id)} userId={user.id} />;
}
