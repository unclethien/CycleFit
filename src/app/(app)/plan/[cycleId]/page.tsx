import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { CycleEditor } from "@/features/cycles/cycle-editor";
import { requirePageUser } from "@/server/auth/middleware";
import { env } from "@/server/env";
import { findEditableCycle } from "@/server/repositories/cycle-editor";

export const metadata: Metadata = { title: "Cycle" };
export const dynamic = "force-dynamic";

export default async function CyclePage({
  params,
}: {
  params: Promise<{ cycleId: string }>;
}) {
  const user = await requirePageUser();
  const { cycleId } = await params;

  const cycle = await findEditableCycle(user.id, cycleId);
  // Someone else's cycle is not found rather than forbidden, matching the
  // Route Handler: answering differently would confirm the id exists.
  if (!cycle) notFound();

  // Whether a second opinion is available is a server fact; the banner only
  // offers Regenerate when there is a model behind it to ask.
  return <CycleEditor cycle={cycle} aiEnabled={env.ENABLE_AI} />;
}
