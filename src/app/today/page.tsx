import type { Metadata } from "next";

import { TodayScreen } from "@/features/today/today-screen";

export const metadata: Metadata = { title: "Today" };

/**
 * `/today` — the PWA's start_url and the offline cold-start target.
 *
 * `force-static` matters: the service worker precaches this route's shell
 * (PWA.md §2), and a shell that needed a server render could not be served
 * from cache in airplane mode. All data arrives client-side.
 */
export const dynamic = "force-static";

export default function TodayPage() {
  return <TodayScreen />;
}
