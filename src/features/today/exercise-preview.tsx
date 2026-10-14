"use client";

import Link from "next/link";

import { Button, Media } from "@/components/nx";
import { YoutubeLinks } from "@/features/exercises/youtube-links";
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
 * network. The YouTube buttons sit straight under the name, above the
 * animation, so how to do the movement is the first thing the sheet offers. "Last time" reads the same fields, in the same order, as the
 * logger's card, so the preview and the logger never disagree about history.
 */
export function ExercisePreview({
  exercise,
  row,
  name,
  target,
  unit,
  close,
}: {
  exercise: PlannedExercise;
  /** The catalog row; null when the snapshot names no such exercise. */
  row: ExerciseName | null;
  name: string;
  /** The line of the row that opened it, "3 × 8 · 135 lb", so the two read alike. */
  target: string;
  unit: EntryUnit;
  close: () => void;
}) {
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
          {target}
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

      {row?.slug ? (
        // The sheet stack outlives a navigation, so the link closes it first.
        <Link
          href={`/library/${row.slug}`}
          className="nx-btn justify-self-start"
          data-variant="plain"
          data-size="sm"
          data-testid="exercise-preview-library"
          onClick={close}
        >
          Exercise details
        </Link>
      ) : null}

      <Button className="w-full" onClick={close}>
        Done
      </Button>
    </div>
  );
}
