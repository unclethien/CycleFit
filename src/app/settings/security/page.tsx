import type { Metadata } from "next";

import { SecurityScreen } from "@/features/settings/security-screen";
import { requirePageUser } from "@/server/auth/middleware";

export const metadata: Metadata = { title: "Security" };
export const dynamic = "force-dynamic";

/**
 * Server Component (FRONTEND_DATA_ARCHITECTURE.md §1): settings is read-only
 * on load, DB-authoritative, and has no offline requirement — so the guard
 * runs on the server and the identity arrives already resolved.
 */
export default async function SecuritySettingsPage() {
  const user = await requirePageUser();

  return <SecurityScreen displayName={user.displayName} isAdmin={user.isAdmin} />;
}
