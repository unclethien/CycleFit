import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { SessionDetailScreen } from "@/features/history/session-detail";
import { requirePageUser } from "@/server/auth/middleware";
import { findOnboardingStatus } from "@/server/repositories/profile";
import { findSessionDetail } from "@/server/repositories/session-history";

export const metadata: Metadata = { title: "Workout" };
export const dynamic = "force-dynamic";

export default async function SessionPage({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  const user = await requirePageUser();
  const { sessionId } = await params;

  const [session, status] = await Promise.all([
    findSessionDetail(user.id, sessionId),
    findOnboardingStatus(user.id),
  ]);

  // Someone else's workout is not found rather than forbidden, matching
  // `/plan/[cycleId]`: answering differently would confirm the id exists.
  if (!session) notFound();

  /**
   * Imperial when there is no profile row, which is the column's own default —
   * so a user whose profile has not been written yet reads the same units the
   * database would have given them rather than a screen that refuses to render.
   */
  return (
    <SessionDetailScreen
      session={session}
      unitSystem={status?.unitSystem ?? "imperial"}
    />
  );
}
