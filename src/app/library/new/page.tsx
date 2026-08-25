import type { Metadata } from "next";

import { CustomExerciseForm } from "@/features/exercises/custom-exercise-form";
import { requirePageUser } from "@/server/auth/middleware";
import { listExerciseTaxonomy } from "@/server/repositories/taxonomy";

export const metadata: Metadata = { title: "New exercise" };
export const dynamic = "force-dynamic";

/**
 * `/library/new` — Server Component shell around the RHF form.
 *
 * Same shape as the library shell: the muscle and equipment options come back
 * with the page rather than costing a second round-trip, and the guard runs on
 * the server so a signed-out visitor never reaches the form.
 */
export default async function NewExercisePage() {
  await requirePageUser();

  const taxonomy = await listExerciseTaxonomy();

  return <CustomExerciseForm taxonomy={taxonomy} />;
}
