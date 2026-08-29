import type { Metadata } from "next";

import { WorkoutScreen } from "@/features/workouts/workout-screen";

export const metadata: Metadata = { title: "Workout" };

/**
 * `/workout` — the logger, and the second offline cold-start target.
 *
 * No session id in the path. A dynamic route builds as server-rendered-on-demand
 * and so has no URL the service worker can precache, and the id would carry
 * nothing the client does not already hold: one active session is an invariant
 * the data layer keeps (`findActiveSession` filters `status = 'active'` with
 * `limit(1)`). `/workout` therefore means "the workout you are in the middle
 * of", which is what a cold start after a force-quit must resolve from a cached
 * document and nothing else. Per-session URLs live at `/history/[sessionId]`.
 *
 * `force-static` for the same reason `/today` is (PWA.md §2): a shell that
 * needed a server render could not be served from cache in airplane mode.
 */
export const dynamic = "force-static";

export default function WorkoutPage() {
  return <WorkoutScreen />;
}
