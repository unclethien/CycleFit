import type { ReactNode } from "react";

import { BottomNav } from "@/features/navigation/bottom-nav";

/**
 * Chrome for every signed-in screen: the content, padded so nothing ends
 * behind the bar, then the bar itself.
 *
 * No data access here, on purpose. `/today` and `/workout` are `force-static`
 * shells the service worker precaches (PWA.md §2); a layout that read cookies
 * or headers would make them dynamic and break the offline cold start. The
 * auth guards stay in the pages that need them.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="app-shell pb-[var(--bottom-nav-height)]">{children}</div>
      <BottomNav />
    </>
  );
}
