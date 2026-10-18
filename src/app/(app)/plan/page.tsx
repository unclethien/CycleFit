import type { Metadata } from "next";

import { CycleList } from "@/features/cycles/cycle-list";
import { withCoachDefaults } from "@/lib/coach/preferences";
import { requirePageUser } from "@/server/auth/middleware";
import { env } from "@/server/env";
import { findOlderCyclesCursor, listCycles } from "@/server/repositories/cycle-editor";
import { findOnboardingStatus } from "@/server/repositories/profile";
import { localDate, resolveTimeZone } from "@/server/time/zone";

export const metadata: Metadata = { title: "Plans" };
export const dynamic = "force-dynamic";

export default async function PlanPage() {
  const user = await requirePageUser();
  const [cycles, olderCursor, status] = await Promise.all([
    listCycles(user.id),
    findOlderCyclesCursor(user.id),
    findOnboardingStatus(user.id),
  ]);

  return (
    <CycleList
      cycles={cycles}
      olderCursor={olderCursor}
      coachName={withCoachDefaults({ coachName: status?.coachName }).coachName}
      aiEnabled={env.ENABLE_AI}
      today={localDate(new Date(), resolveTimeZone(status?.timezone))}
    />
  );
}
