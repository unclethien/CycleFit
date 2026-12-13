import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ReviewScreen } from "@/features/reviews/review-screen";
import { requirePageUser } from "@/server/auth/middleware";
import { env } from "@/server/env";
import { profileToday } from "@/lib/dates/profile-today";
import { findCycleWindow } from "@/server/repositories/cycle-editor";
import { findOnboardingStatus } from "@/server/repositories/profile";

export const metadata: Metadata = { title: "Cycle review" };

/**
 * `force-dynamic`. A review is a reading of the log as it stands, and the
 * screen's first question — has this cycle's window closed, and has anyone
 * measured it — has a different answer every day. Nothing here is on the
 * offline path: the review is computed by a request and the next cycle is
 * drafted by one (PRODUCT_SPEC §14 keeps aggregates out of the offline scope).
 */
export const dynamic = "force-dynamic";

/**
 * `/review/[cycleId]` — a Server Component shell around the client screen.
 *
 * The shell answers only what the client cannot: whether this cycle belongs to
 * the person asking, which unit their loads should be read in, and whether
 * there is a model to ask for the next fortnight. Someone else's cycle is not
 * found rather than forbidden, matching the Route Handlers — answering
 * differently would confirm the id exists.
 */
export default async function CycleReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ cycleId: string }>;
  searchParams: Promise<{ measure?: string | string[] }>;
}) {
  const user = await requirePageUser();
  const { cycleId } = await params;
  // Only the entry links set it. It is the lifter's request to measure, so a
  // plain address (Back, a reload, a bookmark) never measures anything.
  const { measure } = await searchParams;

  const [cycleWindow, status] = await Promise.all([
    findCycleWindow(user.id, cycleId),
    findOnboardingStatus(user.id),
  ]);

  if (cycleWindow === null) notFound();

  return (
    <ReviewScreen
      cycleId={cycleId}
      // Imperial with no profile row, which is the column's own default, so a
      // user whose profile has not been written yet reads the units the
      // database would have given them.
      unitSystem={status?.unitSystem ?? "imperial"}
      // Whether the next cycle can be asked of a model is a server fact; with
      // no model behind the deployment the review offers only the engine.
      aiEnabled={env.ENABLE_AI}
      measureOnArrival={measure === "1"}
      // The header names the plan by its dates, and says when it is still running.
      cycleWindow={cycleWindow}
      today={profileToday(status?.timezone ?? null)}
    />
  );
}
