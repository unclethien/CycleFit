import type { useRouter } from "next/navigation";

import { resetSyncEngine } from "@/features/offline/sync-engine-provider";

type AppRouter = ReturnType<typeof useRouter>;

/**
 * Ends the session and leaves for the login screen.
 *
 * The drain stops before the navigation: sign-out is a soft navigation, so the
 * module-level engine outlives it and would keep delivering this user's queued
 * operations under whatever session comes next. Their queue itself is named
 * after them and stays on the device, waiting for them to sign back in.
 */
export async function signOut(router: AppRouter): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST" });
  resetSyncEngine();
  router.push("/login");
  router.refresh();
}
