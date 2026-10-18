import type { Metadata } from "next";

import { CycleEditor } from "@/features/cycles/cycle-editor";
import { requirePageUser } from "@/server/auth/middleware";
import { db } from "@/server/db/client";
import { isFirstCycle } from "@/server/repositories/cycle-editor";
import { findOnboardingStatus } from "@/server/repositories/profile";

export const metadata: Metadata = { title: "New cycle" };
export const dynamic = "force-dynamic";

/**
 * `/plan/new` — the editor with nothing in it.
 *
 * No row is written until the user saves, so abandoning the page leaves no
 * empty draft behind to clean up later. A hand-built plan follows nothing, so
 * it is a first cycle whenever the user has never finished one, and the empty
 * plan is sized to end on the first Sunday at least 13 days out.
 */
export default async function NewCyclePage() {
  const user = await requirePageUser();
  const [firstCycle, status] = await Promise.all([
    isFirstCycle(db, user.id, { previousCycleId: null }),
    findOnboardingStatus(user.id),
  ]);

  // Loads are typed in the unit the profile chose; imperial with no profile
  // row, as the column.
  return (
    <CycleEditor
      firstCycle={firstCycle}
      unitSystem={status?.unitSystem ?? "imperial"}
      timeZone={status?.timezone ?? null}
    />
  );
}
