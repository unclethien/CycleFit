import type { Metadata } from "next";

import { PreferencesScreen } from "@/features/settings/preferences-screen";
import { requirePageUser } from "@/server/auth/middleware";

export const metadata: Metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

/**
 * `/settings` — Server Component guard around the preferences form.
 *
 * Like `/settings/security`, this is online and DB-authoritative with no
 * offline requirement, so the guard runs on the server; the screen fetches its
 * own values because a save must be able to refresh them in place.
 */
export default async function SettingsPage() {
  await requirePageUser();

  return <PreferencesScreen />;
}
