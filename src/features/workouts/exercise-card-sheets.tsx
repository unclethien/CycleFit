"use client";

import { Button } from "@/components/nx";
import { TargetText } from "@/components/target-text";
import { YoutubeLinks } from "@/features/exercises/youtube-links";
import { openSheet } from "@/features/ui/sheet-store";
import type {
  ExerciseLog,
  PlannedExercise,
} from "@/features/workouts/exercise-card-types";
import { SubstitutePicker } from "@/features/workouts/substitute-picker";
import type { DemoVideo } from "@/lib/exercises/youtube-links";
import { describeTarget } from "@/lib/progression/why-copy";
import type {
  SnapshotExerciseNamePayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * The sheets an exercise box opens from its menu and its diff: the substitute
 * picker, the reason for the target in full, the demonstration videos and the
 * exercise's details. Each is given everything it shows, because a sheet mounts
 * outside the provider of the screen that opened it.
 */

type ExerciseDetails = NonNullable<SnapshotExerciseNamePayload["details"]>;

type SubstitutePickerProps = Parameters<typeof SubstitutePicker>[0];

/** A sheet mounts outside this screen's provider, so it is handed the engine and store. */
export function openSubstitutePicker({
  log,
  name,
  sessionId,
  exerciseNames,
  plan,
  engine,
  db,
}: {
  log: ExerciseLog;
  name: string;
  sessionId: string;
  exerciseNames: readonly SnapshotExerciseNamePayload[];
  plan: SnapshotTodayPlanPayload | null;
  engine: SubstitutePickerProps["engine"];
  db: SubstitutePickerProps["db"];
}): void {
  openSheet((close) => (
    <SubstitutePicker
      log={log}
      name={name}
      sessionId={sessionId}
      exerciseNames={exerciseNames}
      plan={plan}
      engine={engine}
      db={db}
      onDone={close}
    />
  ));
}

/** The reason in full, with the target it argues for. */
export function openWhySheet({
  logId,
  prescription,
  why,
  targetReason,
}: {
  logId: string;
  prescription: PlannedExercise["prescription"];
  why: string | null;
  targetReason: string | null;
}): void {
  const target = prescription === null ? null : describeTarget(prescription);
  const spoken = prescription === null ? null : describeTarget(prescription, "spoken");
  openSheet((close) => (
    <div data-testid={`why-sheet-${logId}`} className="grid gap-3">
      <h3>Why this target</h3>
      {target === null ? null : (
        <p className="text-[length:var(--nx-fs-secondary)] font-semibold tabular-nums">
          <TargetText text={target} spoken={spoken} />
        </p>
      )}
      {[why, targetReason].map((reason) =>
        reason === null ? null : (
          <p
            key={reason}
            className="text-[length:var(--nx-fs-secondary)] leading-normal text-nx-muted"
          >
            {reason}
          </p>
        ),
      )}
      <Button className="w-full" onClick={close}>
        Done
      </Button>
    </div>
  ));
}

/** The exercise now in the slot, so a substitute offers its own videos. */
export function openVideosSheet({
  logId,
  name,
  demoVideos,
}: {
  logId: string;
  name: string;
  demoVideos: readonly DemoVideo[];
}): void {
  openSheet((close) => (
    <div data-testid={`videos-sheet-${logId}`} className="grid gap-3">
      <h3>Demo videos</h3>
      <div className="nx-yt-row">
        <YoutubeLinks
          exerciseName={name}
          videos={demoVideos}
          testIdPrefix={`youtube-${logId}`}
        />
      </div>
      <Button className="w-full" onClick={close}>
        Done
      </Button>
    </div>
  ));
}

/**
 * Whether the saved copy says anything about the exercise in words. A copy
 * saved before the details were carried has none, and an exercise the catalogue
 * describes with nothing has nothing to show, so neither offers the sheet.
 */
export function hasExerciseDetails(
  details: SnapshotExerciseNamePayload["details"],
): details is ExerciseDetails {
  if (details === undefined) return false;
  const shown = shownDetails(details);
  return (
    shown.description !== null || shown.instructions !== null || shown.facts.length > 0
  );
}

/**
 * What of the saved details is worth drawing: text that is not blank, and
 * each list with its blank entries left out and only when something is left.
 */
function shownDetails(details: ExerciseDetails): {
  description: string | null;
  instructions: string | null;
  facts: [string, string][];
} {
  const description = details.description?.trim() ?? "";
  const instructions = details.instructions?.trim() ?? "";
  const lists: [string, readonly string[]][] = [
    ["Main muscles", details.primaryMuscles],
    ["Also works", details.secondaryMuscles],
    ["Equipment", details.equipment],
  ];
  const facts = lists
    .map(([label, values]): [string, string] => [
      label,
      values
        .map((value) => value.trim())
        .filter((value) => value !== "")
        .join(", "),
    ])
    .filter(([, values]) => values !== "");
  return {
    description: description === "" ? null : description,
    instructions: instructions === "" ? null : instructions,
    facts,
  };
}

/**
 * What the catalogue says about the exercise, from the workout's saved copy:
 * its description and its steps when it has them, the muscles it works and the
 * equipment it takes. Read from this phone, so it opens with no connection; the
 * full page with everything else is the library's.
 */
export function openExerciseDetails({
  name,
  details,
}: {
  name: string;
  details: ExerciseDetails;
}): void {
  const { description, instructions, facts } = shownDetails(details);
  openSheet((close) => (
    <div data-testid="exercise-details-sheet" className="grid gap-3">
      <h3>{name}</h3>
      {description === null ? null : (
        <p className="text-[length:var(--nx-fs-secondary)] leading-normal">
          {description}
        </p>
      )}
      {instructions === null ? null : (
        // One step per line in the stored text, so the line breaks are kept.
        <p
          className="text-[length:var(--nx-fs-secondary)] leading-normal whitespace-pre-line"
          data-testid="exercise-details-instructions"
        >
          {instructions}
        </p>
      )}
      {facts.length === 0 ? null : (
        <dl className="grid gap-2">
          {facts.map(([label, values]) => (
            <div key={label}>
              <dt className="text-[length:var(--nx-fs-secondary)] text-nx-muted">
                {label}
              </dt>
              <dd>{values}</dd>
            </div>
          ))}
        </dl>
      )}
      <Button className="w-full" onClick={close}>
        Done
      </Button>
    </div>
  ));
}
