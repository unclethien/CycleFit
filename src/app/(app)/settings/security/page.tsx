import type { Metadata } from "next";

import { SecurityScreen } from "@/features/settings/security-screen";
import { requirePageUser } from "@/server/auth/middleware";
import { hasPassword } from "@/server/auth/password";
import { db } from "@/server/db/client";

export const metadata: Metadata = { title: "Sign-in and security" };
export const dynamic = "force-dynamic";

/**
 * Server Component (FRONTEND_DATA_ARCHITECTURE.md §1): settings is read-only
 * on load, DB-authoritative, and has no offline requirement — so the guard
 * runs on the server and the identity arrives already resolved.
 */
export default async function SecuritySettingsPage() {
  const user = await requirePageUser();

  // Read here rather than behind a route: whether a password exists is a fact
  // about the account, not a list the screen polls, and `router.refresh()`
  // after a save re-runs this.
  const passwordSet = await hasPassword(db, user.id);

  return (
    <SecurityScreen
      displayName={user.displayName}
      username={user.username}
      hasPassword={passwordSet}
      isAdmin={user.isAdmin}
    />
  );
}
