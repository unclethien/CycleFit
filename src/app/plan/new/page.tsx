import type { Metadata } from "next";

import { CycleEditor } from "@/features/cycles/cycle-editor";
import { requirePageUser } from "@/server/auth/middleware";

export const metadata: Metadata = { title: "New cycle" };
export const dynamic = "force-dynamic";

/**
 * `/plan/new` — the editor with nothing in it.
 *
 * No row is written until the user saves, so abandoning the page leaves no
 * empty draft behind to clean up later.
 */
export default async function NewCyclePage() {
  await requirePageUser();

  return <CycleEditor />;
}
