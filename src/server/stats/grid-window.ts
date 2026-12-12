import "server-only";

import { gridStartDay } from "@/lib/stats/heatmap-grid";
import { findProfileSnapshotSettings } from "@/server/repositories/profile";
import { localDate, resolveTimeZone } from "@/server/time/zone";

/** Two years is the widest grid worth drawing on a phone; the screen asks 26. */
export const MAX_GRID_WEEKS = 104;

/**
 * The first day the Overview's activity grid draws, `YYYY-MM-DD` in the user's
 * own zone rather than the server's.
 *
 * Every Overview figure that is counted "over the window" reads its start from
 * here, so the grid, the tiles built from its payload and the records count
 * measure the same period: whole local days from the Monday that opens the
 * oldest column, which is what `gridStartDay` decides for the grid as well.
 */
export async function gridWindowStart(userId: string, weeks: number): Promise<string> {
  const settings = await findProfileSnapshotSettings(userId);
  const timeZone = resolveTimeZone(settings?.timezone);
  return gridStartDay(localDate(new Date(), timeZone), weeks);
}
