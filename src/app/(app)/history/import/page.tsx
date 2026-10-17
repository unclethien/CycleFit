import type { Metadata } from "next";

import {
  ImportScreen,
  type CreatedExerciseOffer,
  type InitialImportRun,
} from "@/features/history/import-screen";
import {
  readImportExerciseId,
  readImportReturnContext,
  readImportRunSelection,
} from "@/lib/imports/client";
import { requirePageUser } from "@/server/auth/middleware";
import { findExerciseNamesByIds } from "@/server/repositories/exercises";
import { findOnboardingStatus } from "@/server/repositories/profile";
import { readWorkoutImport } from "@/server/services/workout-import";

export const metadata: Metadata = { title: "Import a history" };

/**
 * `force-dynamic`. The screen is behind auth and every answer it renders is one
 * user's file, so nothing here may be cached or precached.
 */
export const dynamic = "force-dynamic";

/**
 * The run `?run=` names, as this reader may see it, and when it was read: the
 * client's cache dates the copy by that moment rather than by when it arrived.
 */
async function loadInitialRun(
  userId: string,
  runId: string,
): Promise<InitialImportRun> {
  const run = await readWorkoutImport(userId, runId);
  return { runId, run, loadedAt: Date.now() };
}

/**
 * `/history/import` — a Server Component shell around the client importer.
 *
 * It hands over what the client cannot know before its first request. One is
 * which unit this user enters weight in: the importer's unit control needs a
 * default the moment the screen paints, because an export that does not state
 * its own unit is read in whatever this control says — and a control that
 * starts wrong and corrects itself after a fetch is a control someone submits
 * wrong.
 *
 * The other is the run `?run=<id>` names, so a reloaded or shared address opens
 * on it. It is read with the owner in the query, so another person's run comes
 * back exactly as a missing one does — null — and the screen says "not here"
 * without a filename or a count of it. An id that is not a UUID never reaches
 * the database at all.
 *
 * `created` and `sourceName` are how the custom-exercise form comes back: the
 * exercise it made, and the name it was made for. The exercise is looked up
 * here, only for a run this reader owns and only while it is active, so the
 * screen can offer it by name on that name's row. Every other parameter is
 * ignored.
 */
export default async function ImportHistoryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePageUser();

  const [status, resolved] = await Promise.all([
    findOnboardingStatus(user.id),
    searchParams,
  ]);

  const selection = readImportRunSelection(resolved.run);

  let initialRun: InitialImportRun | null = null;
  let createdExercise: CreatedExerciseOffer | null = null;

  if (selection.kind === "run") {
    initialRun = await loadInitialRun(user.id, selection.runId);
    const { run } = initialRun;

    const context = readImportReturnContext(resolved.run, resolved.sourceName);
    const exerciseId = readImportExerciseId(resolved.created);

    if (run !== null && context !== null && exerciseId !== null) {
      const [exercise] = await findExerciseNamesByIds([exerciseId], user.id);
      // A retired exercise is not one to answer a name with, however it got
      // into the address.
      if (exercise?.active === true) {
        createdExercise = {
          runId: run.id,
          exerciseId: exercise.id,
          name: exercise.name,
          sourceName: context.sourceName,
        };
      }
    }
  }

  return (
    <ImportScreen
      // Imperial when there is no profile row, which is the column's own default.
      unitSystem={status?.unitSystem ?? "imperial"}
      initialRun={initialRun}
      createdExercise={createdExercise}
    />
  );
}
