import type { Metadata } from "next";

import { StatsScreen } from "@/features/stats/stats-screen";
import { readStatsTab } from "@/features/stats/stats-tabs";
import { requirePageUser } from "@/server/auth/middleware";
import { findOnboardingStatus } from "@/server/repositories/profile";
import { listSessionPage } from "@/server/repositories/session-history";

export const metadata: Metadata = { title: "Stats" };

/**
 * `force-dynamic`, unlike `/today` and `/workout`.
 *
 * Those two are precached client shells because an offline cold start has to
 * open them (PWA.md §2). Stats reads aggregates over the whole history, which
 * is explicitly outside the offline scope (PRODUCT_SPEC §14), so it is served
 * from the database on request.
 */
export const dynamic = "force-dynamic";

/**
 * `/stats` — a Server Component shell around the client screen.
 *
 * The shell already has a database connection, so the History segment's first
 * page comes back with the page rather than costing a second round-trip, and
 * the pages after it come from `/api/stats/history`. The other three segments
 * fetch their aggregates client-side, because each is a window the reader
 * changes on the spot. It also reads the `?tab=` the finish flow and old
 * `/history` bookmarks arrive with, so a linked segment opens on that segment.
 */
export default async function StatsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePageUser();

  const [history, status, resolved] = await Promise.all([
    listSessionPage(user.id),
    findOnboardingStatus(user.id),
    searchParams,
  ]);

  // No cursor was passed, so the page cannot be refused.
  if (!history.ok) throw new Error("The first page of history was refused.");

  return (
    <StatsScreen
      initialTab={readStatsTab(resolved.tab)}
      sessions={history.page.sessions}
      nextHistoryCursor={history.page.nextCursor}
      // Imperial when there is no profile row, which is the column's own
      // default — so a user whose profile has not been written yet reads the
      // same units the database would have given them.
      unitSystem={status?.unitSystem ?? "imperial"}
    />
  );
}
