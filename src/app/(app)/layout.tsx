import type { ReactNode } from "react";

import { CoachHost } from "@/features/coach/coach-host";
import { BottomNav } from "@/features/navigation/bottom-nav";
import { AppSyncProvider } from "@/features/offline/app-sync-provider";
import { AppearanceSync } from "@/features/ui/appearance-sync";
import { Sheets } from "@/features/ui/sheets";
import { Toast } from "@/features/ui/toast";

/**
 * Chrome for every signed-in screen: the content, padded so nothing ends
 * behind the bar, then the bar itself, the sheet stack, the coach's host and
 * the toast line.
 *
 * The offline queue is opened once, here. `SyncEngine.start()` is not
 * reference-counted, so a per-screen provider and a layout one would stop each
 * other's drain; one mount above everything also lets the coach's host keep one
 * conversation — and a pending plan change — alive across navigation.
 *
 * No data access here, on purpose. `/today` and `/workout` are `force-static`
 * shells the service worker precaches (PWA.md §2); a layout that read cookies
 * or headers would make them dynamic and break the offline cold start. The
 * auth guards stay in the pages that need them; `AppSyncProvider` and
 * `AppearanceSync` read the browser's own cookie and profile, after hydration,
 * for the same reason.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <AppSyncProvider>
      <div className="app-shell pb-[var(--bottom-nav-height)]">{children}</div>
      <BottomNav />
      <Sheets />
      <CoachHost />
      <Toast />
      <AppearanceSync />
    </AppSyncProvider>
  );
}
