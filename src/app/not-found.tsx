import type { Metadata } from "next";

import { NotFoundView } from "@/features/ui/not-found-view";

export const metadata: Metadata = { title: "Page not found" };

/**
 * An address that matches no screen. It renders in the root layout and so
 * without the tab bar: a signed-out visitor or a mistyped path lands here, and
 * the page carries its own way to Today (which sends a signed-out visitor to
 * sign in).
 */
export default function NotFound() {
  return <NotFoundView />;
}
