import { redirect } from "next/navigation";

/**
 * `/history` — kept as a permanent redirect into the Stats screen.
 *
 * History moved under `/stats` when Stats became the analytics hub; the route
 * stays because links to it are already out in the world — the finish flow's
 * own back link, browser bookmarks, and every session detail page, which still
 * lives at `/history/[sessionId]` and is not affected by this.
 */
export default function HistoryPage(): never {
  redirect("/stats?tab=history");
}
