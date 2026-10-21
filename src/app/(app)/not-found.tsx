import type { Metadata } from "next";

import { NotFoundView } from "@/features/ui/not-found-view";

export const metadata: Metadata = { title: "Page not found" };

/**
 * A signed-in screen that called `notFound()`: a plan, an exercise or a
 * workout that is gone. It sits below the layout, so the tab bar, the sheets
 * and the coach stay up beside it, the same arrangement as the route's error
 * boundary.
 */
export default function AppNotFound() {
  return <NotFoundView />;
}
