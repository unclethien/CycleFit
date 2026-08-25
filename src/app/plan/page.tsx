import type { Metadata } from "next";

import { CycleList } from "@/features/cycles/cycle-list";
import { requirePageUser } from "@/server/auth/middleware";
import { listCycles } from "@/server/repositories/cycle-editor";

export const metadata: Metadata = { title: "Plans" };
export const dynamic = "force-dynamic";

export default async function PlanPage() {
  const user = await requirePageUser();

  return <CycleList cycles={await listCycles(user.id)} />;
}
