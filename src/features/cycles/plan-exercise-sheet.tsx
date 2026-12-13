"use client";

import Link from "next/link";

import { Button, Row } from "@/components/nx";
import { TargetText } from "@/components/target-text";
import { YoutubeLinks } from "@/features/exercises/youtube-links";
import { exerciseLine, groupTitle } from "@/lib/cycles/describe";
import { PROGRESSION_STRATEGY_LABELS } from "@/lib/cycles/labels";
import type { UnitSystem } from "@/lib/workouts/load-units";
import type {
  EditableExercise,
  EditableGroup,
} from "@/server/repositories/cycle-editor";

/**
 * One exercise of a live or finished plan, opened from its row: the plan's
 * target for it in full, the rule it follows and the group it runs in, and the
 * ways out to see how it is done. Read only, because the plan is changed
 * through the Change plan menu and not row by row.
 */
export function PlanExerciseSheet({
  exercise,
  group,
  groupIndex,
  unitSystem,
  loadNote,
  close,
}: {
  exercise: EditableExercise;
  /** The group the exercise runs in, with its place among the day's groups. */
  group: EditableGroup | undefined;
  groupIndex: number;
  unitSystem: UnitSystem;
  /** Where the load came from, when the line still describes it. */
  loadNote: string | null;
  close: () => void;
}) {
  const strategy = exercise.progressionStrategy;
  const rule =
    strategy === "manual"
      ? null
      : (PROGRESSION_STRATEGY_LABELS[
          strategy as keyof typeof PROGRESSION_STRATEGY_LABELS
        ] ?? null);

  return (
    <div className="grid gap-3" data-testid="plan-exercise-sheet">
      <div>
        <h3>{exercise.exerciseName}</h3>
        <p
          className="text-[length:var(--nx-fs-secondary)] text-nx-muted tabular-nums"
          data-testid="plan-exercise-target"
        >
          <TargetText
            text={exerciseLine(exercise, unitSystem, "No targets set")}
            spoken={exerciseLine(exercise, unitSystem, "No targets set", "spoken")}
          />
        </p>
      </div>

      <div className="nx-yt-row">
        <YoutubeLinks
          exerciseName={exercise.exerciseName}
          videos={[]}
          testIdPrefix="plan-exercise-youtube"
        />
      </div>

      {rule === null && group === undefined ? null : (
        <div className="nx-box">
          {rule === null ? null : <Row title="Rule" value={rule} />}
          {group === undefined ? null : (
            <Row title="Group" value={groupTitle(group, groupIndex)} />
          )}
        </div>
      )}

      {loadNote === null ? null : (
        <p
          className="text-[length:var(--nx-fs-secondary)] text-nx-muted"
          data-testid="plan-exercise-load-source"
        >
          {loadNote}
        </p>
      )}
      {exercise.note ? (
        <p className="text-[length:var(--nx-fs-secondary)] text-nx-muted">
          {exercise.note}
        </p>
      ) : null}

      {exercise.exerciseSlug ? (
        // The sheet stack outlives a navigation, so the link closes it first.
        <Link
          href={`/library/${exercise.exerciseSlug}`}
          className="nx-btn justify-self-start"
          data-variant="plain"
          data-size="sm"
          data-testid="plan-exercise-library"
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
