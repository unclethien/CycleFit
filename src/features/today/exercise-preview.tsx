"use client";

import { Button, Media } from "@/components/nx";
import { TargetText } from "@/components/target-text";
import { YoutubeLinks } from "@/features/exercises/youtube-links";
import { OnlineOnlyLink, useServerUnreachable } from "@/features/offline/online-only";
import {
  hasExerciseDetails,
  openExerciseDetails,
} from "@/features/workouts/exercise-card-sheets";
import type { EntryUnit } from "@/lib/workouts/load-units";
import { summarizeWorkingSets } from "@/lib/workouts/set-summary";
import type {
  SnapshotTodayPlanPayload,
  WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";
import { previousSummaryCopy } from "@/lib/workouts/target-copy";

type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];
type ExerciseName = WorkoutSnapshotPayload["exerciseNames"][number];

/**
 * One of today's exercises, opened from its Today row before the workout
 * starts: what it looks like, what the plan asks, and what was done last time.
 *
 * Everything drawn comes from the offline snapshot, so the sheet opens in
 * airplane mode; only the ways out (YouTube, the library page) need a
 * network, and with none the exercise's saved details stand in for the
 * library page. The YouTube buttons sit straight under the name, above the
 * animation, so how to do the movement is the first thing the sheet offers. "Last time" reads the same fields, in the same order, as the
 * logger's card, so the preview and the logger never disagree about history.
 * The catalogue's steps, when the exercise has them, sit under the animation:
 * they were saved with the workout, so they read offline too.
 */
export function ExercisePreview({
  exercise,
  row,
  name,
  target,
  spoken,
  unit,
  close,
}: {
  exercise: PlannedExercise;
  /** The catalog row; null when the snapshot names no such exercise. */
  row: ExerciseName | null;
  name: string;
  /** The line of the row that opened it, "3 × 8 · 135 lb", so the two read alike. */
  target: string;
  /** The same line in words, for a screen reader. */
  spoken: string;
  unit: EntryUnit;
  close: () => void;
}) {
  // With no connection the library page cannot open, so the details this
  // phone saved with the workout stand in for it; null when there are none.
  const savedDetails = row?.details;
  const offlineDetails =
    useServerUnreachable() && hasExerciseDetails(savedDetails) ? savedDetails : null;
  // Saved with the workout, so the steps read offline as well.
  const instructions = savedDetails?.instructions?.trim() || null;
  const previous = exercise.previousPerformanceSummary
    ? previousSummaryCopy(exercise.previousPerformanceSummary, unit)
    : exercise.previousPerformance
      ? summarizeWorkingSets(exercise.previousPerformance.sets, unit)
      : null;

  return (
    <div className="grid gap-3" data-testid="exercise-preview">
      <div>
        <h3>{name}</h3>
        <p
          className="text-[length:var(--nx-fs-secondary)] text-nx-muted tabular-nums"
          data-testid="exercise-preview-target"
        >
          <TargetText text={target} spoken={spoken} />
        </p>
      </div>

      <div className="nx-yt-row" data-testid="exercise-preview-youtube">
        <YoutubeLinks
          exerciseName={name}
          videos={row?.demoVideos ?? []}
          testIdPrefix="exercise-preview-youtube"
        />
      </div>

      <Media
        gifPath={row?.mediaGifPath ?? null}
        imagePath={row?.mediaImagePath ?? null}
        alt={name}
        testId="exercise-preview-media"
      />

      {instructions === null ? null : (
        // One step per line in the stored text, so the line breaks are kept.
        <p
          className="text-[length:var(--nx-fs-secondary)] leading-normal whitespace-pre-line"
          data-testid="exercise-preview-instructions"
        >
          {instructions}
        </p>
      )}

      {previous === null ? null : (
        <p
          className="text-[length:var(--nx-fs-secondary)] text-nx-muted tabular-nums"
          data-testid="exercise-preview-previous"
        >
          Last time: {previous}
        </p>
      )}
      {exercise.note ? (
        <p className="text-[length:var(--nx-fs-secondary)] text-nx-muted">
          {exercise.note}
        </p>
      ) : null}

      {/*
        Offline, the saved details open on top of the preview. A copy saved
        before details were carried has none, and then the link stays and says
        it needs a connection.
      */}
      {offlineDetails !== null ? (
        <Button
          size="sm"
          variant="plain"
          className="justify-self-start"
          data-testid="exercise-preview-details"
          onClick={() => openExerciseDetails({ name, details: offlineDetails })}
        >
          Exercise details
        </Button>
      ) : row?.slug ? (
        // The sheet stack outlives a navigation, so the link closes it first.
        <OnlineOnlyLink
          href={`/library/${row.slug}`}
          className="nx-btn justify-self-start"
          data-variant="plain"
          data-size="sm"
          data-testid="exercise-preview-library"
          onClick={close}
        >
          Exercise details
        </OnlineOnlyLink>
      ) : null}

      <Button className="w-full" onClick={close}>
        Done
      </Button>
    </div>
  );
}
