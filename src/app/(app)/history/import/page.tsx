import type { Metadata } from "next";

import { ImportScreen } from "@/features/history/import-screen";
import { requirePageUser } from "@/server/auth/middleware";
import { findOnboardingStatus } from "@/server/repositories/profile";

export const metadata: Metadata = { title: "Import a history" };

/**
 * `force-dynamic`. The screen is behind auth and every answer it renders is one
 * user's file, so nothing here may be cached or precached.
 */
export const dynamic = "force-dynamic";

/**
 * `/history/import` — a Server Component shell around the client importer.
 *
 * It hands over one fact the client cannot know before its first request: which
 * unit this user enters weight in. The importer's unit control needs a default
 * the moment the screen paints, because an export that does not state its own
 * unit is read in whatever this control says — and a control that starts wrong
 * and corrects itself after a fetch is a control someone submits wrong.
 *
 * No run is loaded here. A run only exists after an upload, and there is no
 * screen that lists earlier runs: an import is finished when its names are
 * answered, and what it produced is then ordinary history.
 */
export default async function ImportHistoryPage() {
  const user = await requirePageUser();
  const status = await findOnboardingStatus(user.id);

  // Imperial when there is no profile row, which is the column's own default.
  return <ImportScreen unitSystem={status?.unitSystem ?? "imperial"} />;
}
