import type { ReactNode } from "react";

import { BottomNav } from "@/features/navigation/bottom-nav";
import { AppearanceSync } from "@/features/ui/appearance-sync";
import { Sheets } from "@/features/ui/sheets";
import { Toast } from "@/features/ui/toast";

/**
 * Chrome for every signed-in screen: the content, padded so nothing ends
 * behind the bar, then the bar itself, the sheet stack and the toast line.
 *
 * No data access here, on purpose. `/today` and `/workout` are `force-static`
 * shells the service worker precaches (PWA.md §2); a layout that read cookies
 * or headers would make them dynamic and break the offline cold start. The
 * auth guards stay in the pages that need them; `AppearanceSync` reads the
 * profile from the browser, after hydration, for the same reason.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="app-shell pb-[var(--bottom-nav-height)]">{children}</div>
      <BottomNav />
      <Sheets />
      <Toast />
      <AppearanceSync />
    </>
  );
}
