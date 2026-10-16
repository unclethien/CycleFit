"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Icon } from "@/components/icon";
import { Button } from "@/components/nx";
import { RestTodayControl } from "@/features/today/rest-today-control";
import { ExercisePreview } from "@/features/today/exercise-preview";
import { useStartToday } from "@/features/today/use-start-today";
import { WorkoutDurationControl } from "@/features/today/workout-duration-control";
import { openSheet } from "@/features/ui/sheet-store";
import { useActiveSession } from "@/features/workouts/use-active-session";
import { dayDate } from "@/lib/cycles/describe";
import { entryUnitFor, formatLoad, fromKilograms } from "@/lib/workouts/load-units";
import type {
  SnapshotTodayPlanPayload,
  WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";

type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];

/**
 * Today's workout, as one box: the day's name and size in its header, the
 * exercises as its rows (each opens a preview of that exercise), and under it
 * the one way in.
 *
 * A session already under way replaces all of it with the way back, because
 * starting a second one is never what the person opened Today for. Everything
 * reads the offline snapshot, so the box draws the same in airplane mode.
 */
export function WorkoutCard() {
  const router = useRouter();
  const { session, snapshot, isPending } = useActiveSession();

  if (isPending) {
    return (
      <p
        className="text-[length:var(--nx-fs-secondary)] text-nx-muted"
        data-testid="today-workout-loading"
      >
        Loading today’s workout…
      </p>
    );
  }

  if (session !== null) {
    return (
      <section className="grid gap-2" data-testid="today-workout-active">
        <div className="nx-box">
          <DayHead
            title="Workout in progress"
            meta={`Started ${startedAt(session.startedAt)}`}
          />
        </div>
        <Button
          variant="primary"
          className="nx-go"
          icon="play"
          data-testid="resume-workout"
          onClick={() => router.push("/workout")}
        >
          Resume workout
        </Button>
      </section>
    );
  }

  return <PlannedToday snapshot={snapshot} />;
}

/**
 * The planned day, whatever it holds: a workout to start, a rest day, one
 * already done, or nothing yet. Also drawn by the logger when no session is
 * open, so both screens offer the same day the same way.
 */
export function PlannedToday({
  snapshot,
}: {
  snapshot: WorkoutSnapshotPayload | null;
}) {
  const plan = snapshot?.todayPlan ?? null;
  const upcoming = snapshot?.preferences.upcomingCycleStartsOn ?? null;
  const followsEarlier = snapshot?.preferences.upcomingCycleHasEarlierPlan === true;

  if (plan === null && upcoming !== null) {
    return (
      <section className="nx-box" data-testid="today-workout-upcoming">
        <DayHead
          title={`Your ${followsEarlier ? "new plan" : "first cycle"} starts ${dayDate(upcoming, 0)}`}
        />
        <div className="nx-day-body">
          <p>
            {followsEarlier
              ? "No planned workout until then. Your new plan is ready to look over."
              : "Nothing to log until then. Your plan is ready to look over."}
          </p>
          <Link href="/plan" className="nx-link" data-testid="today-plan-link">
            View your plan
          </Link>
        </div>
      </section>
    );
  }

  if (plan === null) {
    return (
      <section className="nx-box" data-testid="today-workout-none">
        <DayHead title="Nothing planned today" />
        <div className="nx-day-body">
          <p>Build a cycle and today’s workout shows up here.</p>
          <Link href="/plan" className="nx-link" data-testid="today-plan-link">
            Plan a cycle
          </Link>
        </div>
      </section>
    );
  }

  if (plan.completedSessionId) {
    return (
      <section className="nx-box" data-testid="today-workout-completed">
        <DayHead title={`${plan.name ?? "Workout"} completed`} />
        <div className="nx-day-body">
          <p>
            Your recovered workout is saved. You do not need to repeat it on its moved
            date.
          </p>
          <Link href={`/history/${plan.completedSessionId}`} className="nx-link">
            View workout
          </Link>
        </div>
      </section>
    );
  }

  if (plan.isRest) {
    return (
      <section className="nx-box" data-testid="today-workout-rest">
        <DayHead title="Rest day" />
        <div className="nx-day-body">
          <p>Nothing to log. Recovery is part of the cycle.</p>
        </div>
      </section>
    );
  }

  return <PlannedDay today={plan} snapshot={snapshot} />;
}

/**
 * The plan when today is a workout to start, and null for every other day:
 * nothing planned, a cycle not begun, a day already done, a rest day. The
 * logger's Start tab asks this before drawing its own layout of the day, so
 * both screens agree on which days are startable.
 */
export function startablePlan(
  snapshot: WorkoutSnapshotPayload | null,
): SnapshotTodayPlanPayload | null {
  const plan = snapshot?.todayPlan ?? null;
  if (plan === null || plan.completedSessionId || plan.isRest) return null;
  return plan;
}

/** A day to start, as Today's compact box: folded when long, Start under it. */
function PlannedDay({
  today,
  snapshot,
}: {
  today: SnapshotTodayPlanPayload;
  snapshot: WorkoutSnapshotPayload | null;
}) {
  const exerciseNames = snapshot?.exerciseNames ?? [];
  const { start, starting, error } = useStartToday(today, exerciseNames);
  const [listOpen, setListOpen] = useState(false);
  const firstRevealed = useRef<HTMLButtonElement>(null);

  // The "N more" button leaves the page as it opens; focus goes to the first
  // row it revealed, so a keyboard or screen reader carries on from there
  // instead of starting over at the top.
  useEffect(() => {
    if (listOpen) firstRevealed.current?.focus();
  }, [listOpen]);

  const unit = entryUnitFor(snapshot?.preferences.unitSystem ?? "imperial");
  const exercises = orderedExercises(today);
  const exerciseCount = exercises.length;
  const meta = dayMeta(today);

  // A long day folds to its first few rows so the way in stays on the first
  // screen; the rest is one tap away, and all of it is in the logger.
  const folded = !listOpen && exerciseCount > FOLD_AFTER + 1;
  const shown = folded ? exercises.slice(0, FOLD_AFTER) : exercises;
  const hidden = exercises.slice(FOLD_AFTER);
  const hiddenSets = hidden.reduce((sum, exercise) => sum + (exercise.sets ?? 1), 0);

  return (
    <section className="grid gap-2" data-testid="today-workout">
      <div className="nx-box">
        <DayHead title={today.name ?? "Today’s workout"} meta={meta} />
        <ul className="nx-daylist" data-testid="today-exercise-list">
          {shown.map((exercise, index) => {
            const load = targetLoad(exercise, unit);
            const name = exerciseName(exercise, exerciseNames);
            const target = [setsAndReps(exercise), load]
              .filter((part): part is string => part !== null)
              .join(" · ");
            const revealed = listOpen && index === FOLD_AFTER;
            // A row opens the exercise before anything starts: the one place
            // Today shows what a movement looks like and what it did last time.
            const preview = (): void => {
              openExercisePreview({ exercise, exerciseNames, name, target, unit });
            };
            return (
              <li key={exercise.id}>
                <button
                  type="button"
                  className="nx-daylist-row"
                  ref={revealed ? firstRevealed : undefined}
                  data-testid={`today-exercise-${exercise.id}`}
                  onClick={preview}
                >
                  <span className="nx-daylist-name">{name}</span>
                  <span className="nx-daylist-what tabular-nums">
                    <span>{setsAndReps(exercise)}</span>
                    {load === null ? null : <span> · {load}</span>}
                  </span>
                  <Icon name="chevronRight" />
                </button>
              </li>
            );
          })}
          {folded ? (
            <li>
              <button
                type="button"
                className="nx-daylist-more"
                aria-expanded="false"
                onClick={() => setListOpen(true)}
              >
                <span className="nx-daylist-name">{hidden.length} more</span>
                <span className="nx-daylist-what tabular-nums">
                  {hiddenSets} {hiddenSets === 1 ? "set" : "sets"}
                </span>
              </button>
            </li>
          ) : null}
        </ul>
        {today.notes ? <p className="nx-day-note">{today.notes}</p> : null}
      </div>

      <Button
        variant="primary"
        className="nx-go"
        icon="play"
        disabled={starting}
        data-testid="start-workout"
        onClick={() => void start()}
      >
        {starting ? "Starting…" : "Start workout"}
      </Button>

      <div className="nx-day-alt">
        <WorkoutDurationControl plan={today} exerciseNames={exerciseNames} />
        <RestTodayControl plan={today} />
      </div>

      {error === null ? null : (
        <p className="nx-field-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** Rows a long day shows before folding the rest into one "N more" row. */
const FOLD_AFTER = 3;

/**
 * The day's exercises by the plan's own position, not array order: position
 * is what the server stores, and both screens that draw the day list it.
 */
export function orderedExercises(plan: SnapshotTodayPlanPayload): PlannedExercise[] {
  return [...plan.plannedExercises].sort((a, b) => a.position - b.position);
}

/** "~53 min · 6 exercises · 19 sets": the day's size in one line. */
export function dayMeta(plan: SnapshotTodayPlanPayload): string {
  const exerciseCount = plan.plannedExercises.length;
  const setCount = plan.plannedExercises.reduce(
    (sum, exercise) => sum + (exercise.sets ?? 1),
    0,
  );
  return [
    plan.estimatedMinutes === null ? null : `~${String(plan.estimatedMinutes)} min`,
    `${String(exerciseCount)} ${exerciseCount === 1 ? "exercise" : "exercises"}`,
    `${String(setCount)} ${setCount === 1 ? "set" : "sets"}`,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}

/** Opens a planned exercise's preview sheet, before anything has started. */
export function openExercisePreview({
  exercise,
  exerciseNames,
  name,
  target,
  unit,
}: {
  exercise: PlannedExercise;
  exerciseNames: WorkoutSnapshotPayload["exerciseNames"];
  name: string;
  target: string;
  unit: "kg" | "lb";
}): void {
  const row = exerciseNames.find((entry) => entry.id === exercise.exerciseId) ?? null;
  openSheet((close) => (
    <ExercisePreview
      exercise={exercise}
      row={row}
      name={name}
      target={target}
      unit={unit}
      close={close}
    />
  ));
}

/** A day box's header: what the day is, and its size or place in the cycle. */
function DayHead({ title, meta }: { title: string; meta?: string }) {
  return (
    <h2 className="nx-box-head nx-day-head">
      <span className="nx-day-name">{title}</span>
      {meta === undefined ? null : <span className="nx-day-meta">{meta}</span>}
    </h2>
  );
}

export function exerciseName(
  exercise: PlannedExercise,
  names: WorkoutSnapshotPayload["exerciseNames"],
): string {
  return (
    names.find((row) => row.id === exercise.exerciseId)?.name ?? "Unnamed exercise"
  );
}

/** "3 × 8", "3 × 6-8", "3 × 45 s", or "3 sets" when the plan names no target. */
export function setsAndReps(exercise: PlannedExercise): string {
  const sets = String(exercise.sets ?? 1);
  const { repMin, repMax, targetDurationSeconds } = exercise;

  if (repMin === null && repMax === null) {
    return targetDurationSeconds === null
      ? `${sets} sets`
      : `${sets} × ${String(targetDurationSeconds)} s`;
  }
  if (repMin === null || repMax === null || repMin === repMax) {
    return `${sets} × ${String(repMin ?? repMax)}`;
  }
  return `${sets} × ${String(repMin)}-${String(repMax)}`;
}

/** The planned load in the user's unit, or null when the plan sets none. */
export function targetLoad(
  exercise: PlannedExercise,
  unit: "kg" | "lb",
): string | null {
  if (exercise.targetLoadKg === null) return null;
  const kg = Number(exercise.targetLoadKg);
  if (!Number.isFinite(kg) || kg <= 0) return null;
  return `${formatLoad(fromKilograms(kg, unit))} ${unit}`;
}

function startedAt(instant: string): string {
  return new Date(instant).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}
