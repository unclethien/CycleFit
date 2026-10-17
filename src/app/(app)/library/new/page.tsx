import type { Metadata } from "next";

import { CustomExerciseForm } from "@/features/exercises/custom-exercise-form";
import {
  readImportReturnContext,
  type ImportReturnContext,
} from "@/lib/imports/client";
import { requirePageUser } from "@/server/auth/middleware";
import { findOwnedRun } from "@/server/repositories/workout-imports";
import { listExerciseTaxonomy } from "@/server/repositories/taxonomy";

export const metadata: Metadata = { title: "New exercise" };
export const dynamic = "force-dynamic";

/**
 * `/library/new` — Server Component shell around the RHF form.
 *
 * Same shape as the library shell: the muscle and equipment options come back
 * with the page rather than costing a second round-trip, and the guard runs on
 * the server so a signed-out visitor never reaches the form.
 *
 * Opened from a workout import it arrives with `importRun=<uuid>` and
 * `sourceName=<the file's name for it>`. Those are read as typed fields — a
 * UUID and a bounded name, each exactly once — and handed to the form only
 * when the run is this reader's workout import. A foreign, missing or
 * malformed run leaves the form exactly as plain `/library/new`, so a link
 * cannot learn whether a run exists. There is no return URL to read: the form
 * builds its way back from the run id, and any other parameter is ignored.
 */
export default async function NewExercisePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePageUser();

  const [taxonomy, resolved] = await Promise.all([
    listExerciseTaxonomy(user.id),
    searchParams,
  ]);

  const context = readImportReturnContext(resolved.importRun, resolved.sourceName);

  let importReturn: ImportReturnContext | null = null;
  if (context !== null && (await findOwnedRun(user.id, context.runId)) !== undefined) {
    importReturn = context;
  }

  return <CustomExerciseForm taxonomy={taxonomy} importReturn={importReturn} />;
}
