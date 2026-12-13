"use client";

import { useMemo } from "react";

import { Icon } from "@/components/icon";
import { Button } from "@/components/nx";
import { RestTodayControl } from "@/features/today/rest-today-control";
import { useStartToday } from "@/features/today/use-start-today";
import {
  dayMeta,
  exerciseName,
  openExercisePreview,
  orderedExercises,
  setsAndReps,
  StaleDayNotice,
  startLabel,
  targetLoad,
} from "@/features/today/workout-card";
import { useProfileNow } from "@/features/today/use-profile-day";
import { WorkoutDurationControl } from "@/features/today/workout-duration-control";
import { CycleStrip } from "@/features/workouts/cycle-strip";
import { CHIP_CLASS } from "@/features/workouts/exercise-card-parts";
import { FailedOperations } from "@/features/workouts/failed-operations";
import { FreestyleStart } from "@/features/workouts/freestyle-picker";
import type { PrescriptionKind } from "@/domain/progression/next-prescription";
import type { PendingOp } from "@/lib/offline/db";
import { readProfileTimeZone } from "@/lib/offline/workout-readiness";
import {
  chipOf,
  isFeelDrop,
  type PrescriptionCopyInput,
} from "@/lib/progression/why-copy";
import { entryUnitFor } from "@/lib/workouts/load-units";
import { sidesFor } from "@/lib/workouts/modality";
import { openingTargets } from "@/lib/workouts/materialize-session";
import {
  cycleDayCountOf,
  type SnapshotTodayPlanPayload,
  type WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";
import { targetLine } from "@/lib/workouts/target-copy";
import { offersFreestyle } from "@/lib/workouts/today-card";

/**
 * The Start tab when today is a workout to start: the whole day as a briefing,
 * with Start pinned above the tab bar.
 *
 * Today's card is a compact way in beside everything else Today holds, so it
 * folds a long day. Here the day is the page, so nothing folds: the day's name
 * as the title, where it sits in the cycle, and every exercise with the target
 * it opens with and the engine's verdict on it. The energy is the lifter's own
 * numbers, not decoration.
 *
 * Started through `useStartToday`, the same path Today's card uses, and drawn
 * from the snapshot alone, so it works in airplane mode.
 */
export function StartBriefing({
  plan,
  snapshot,
  ops,
}: {
  plan: SnapshotTodayPlanPayload;
  snapshot: WorkoutSnapshotPayload | null;
  ops: PendingOp[];
}) {
  const exerciseNames = useMemo(() => snapshot?.exerciseNames ?? [], [snapshot]);
  const zone = readProfileTimeZone(snapshot);
  const now = useProfileNow(zone);
  const startToday = useStartToday(plan, exerciseNames, { zone });
  const {
    start,
    starting,
    error,
    stalePlan,
    refreshing,
    refresh,
    gated,
    checking,
    clockDisagrees,
  } = startToday;
  const unit = entryUnitFor(snapshot?.preferences.unitSystem ?? "imperial");

  const rows = useMemo(() => {
    const laterality = new Map(exerciseNames.map((row) => [row.id, row.laterality]));
    return orderedExercises(plan).map((exercise) => {
      const load = targetLoad(exercise, unit);
      // What the logger opens with, which is the engine's target where it set
      // one; the plan's own line when no set shares a number worth printing.
      const side = laterality.get(exercise.exerciseId);
      const line =
        targetLine({ sets: openingTargets(exercise, side) }, unit) ??
        [setsAndReps(exercise), load]
          .filter((part): part is string => part !== null)
          .join(" · ");
      // A one-sided set is one set done on each side, as the logger says it.
      const target =
        sidesFor(side).length === 2 && line !== "" ? `${line} · each side` : line;
      return {
        exercise,
        name: exerciseName(exercise, exerciseNames),
        prescription: exercise.prescription ?? null,
        target,
      };
    });
  }, [plan, exerciseNames, unit]);

  const dayCount = cycleDayCountOf(plan);
  // The strip draws nothing for a day outside the cycle; neither does its line.
  const dayInCycle = plan.dayOffset >= 0 && plan.dayOffset < dayCount;
  const { sessionsDone, streakWeeks } = plan.progress;
  const kinds = kindSummary(rows.map((row) => row.prescription));

  return (
    <main className="nx-page nx-workout nx-brief">
      <header className="nx-pagehdr nx-brief-hdr">
        <div className="nx-brief-title">
          <h1>{plan.name ?? "Today’s workout"}</h1>
          <p className="nx-brief-meta" data-testid="start-meta">
            {dayMeta(plan)}
          </p>
        </div>
        {/* No Home here: the tab bar shows on the briefing and already has Today. */}
      </header>

      <div className="grid gap-3">
        {/* Over every group, as on the logger's other states: see WorkoutScreen. */}
        <FailedOperations ops={ops} />

        <div data-testid="workout-none">
          <section className="grid gap-3" data-testid="today-workout">
            <section
              className="nx-box nx-brief-cycle"
              aria-label="This cycle"
              data-testid="start-cycle"
            >
              <div className="nx-brief-strip">
                <CycleStrip
                  dayOffset={plan.dayOffset}
                  dayCount={dayCount}
                  level={0}
                  testId="start-cycle-strip"
                  decorative
                />
              </div>
              <dl className="nx-cycleline">
                {dayInCycle ? (
                  <div>
                    <dt>Day</dt>
                    <dd data-testid="start-cycle-day">
                      {plan.dayOffset + 1} of {dayCount}
                    </dd>
                  </div>
                ) : null}
                <div>
                  <dt>Session</dt>
                  <dd data-testid="start-cycle-session">
                    {sessionsDone + 1} this cycle
                  </dd>
                </div>
                {/* A run to keep going, so only once there is one. */}
                {streakWeeks === 0 ? null : (
                  <div data-active>
                    <dt>
                      <Icon name="flame" />
                      Streak
                    </dt>
                    <dd data-testid="start-cycle-streak">
                      {streakWeeks} {streakWeeks === 1 ? "week" : "weeks"}
                    </dd>
                  </div>
                )}
              </dl>
            </section>

            <div className="nx-box">
              <div className="nx-box-head nx-brief-boxhead">
                <h2>Exercises</h2>
                {kinds === null ? null : (
                  <span className="nx-day-meta" data-testid="start-kinds">
                    {kinds}
                  </span>
                )}
              </div>
              <ul className="nx-daylist" data-testid="today-exercise-list">
                {rows.map(({ exercise, name, prescription, target }) => {
                  const chip = prescription === null ? null : chipOf(prescription);
                  return (
                    <li key={exercise.id}>
                      <button
                        type="button"
                        className="nx-brief-row"
                        data-testid={`today-exercise-${exercise.id}`}
                        onClick={() =>
                          openExercisePreview({
                            exercise,
                            exerciseNames,
                            name,
                            target,
                            unit,
                          })
                        }
                      >
                        <span className="nx-brief-row-text">
                          <span className="nx-brief-row-name">{name}</span>
                          <span className="nx-brief-row-target">
                            {prescription === null || chip === null ? null : (
                              <span
                                className={CHIP_CLASS[prescription.kind]}
                                data-testid={`start-kind-${exercise.id}`}
                              >
                                {chip}
                              </span>
                            )}
                            <span>{target}</span>
                          </span>
                        </span>
                        <Icon name="chevronRight" />
                      </button>
                    </li>
                  );
                })}
              </ul>
              {plan.notes ? <p className="nx-day-note">{plan.notes}</p> : null}
            </div>

            {stalePlan === null ? null : (
              <StaleDayNotice
                planDate={stalePlan}
                now={now}
                zone={zone}
                refreshing={refreshing}
                refresh={refresh}
                gated={gated}
                clockDisagrees={clockDisagrees}
              />
            )}

            {/*
              In the page rather than the dock, so a two-line message cannot
              grow the dock over the rows the page padded itself to clear.
            */}
            {error === null ? null : (
              <p className="nx-field-error" role="alert">
                {error}
              </p>
            )}

            {/*
              Pinned on the tab bar so the way in is on the first screen however
              long the day is; the page pads itself so the last row clears it.
              Before the alternatives in the document, so a keyboard reaches it
              straight after the exercises, as on Today.
            */}
            <div className="nx-startdock" data-testid="start-dock">
              <div className="nx-startdock-in">
                <Button
                  variant="primary"
                  className="nx-go"
                  icon="play"
                  disabled={starting || gated}
                  data-testid="start-workout"
                  onClick={() => void start()}
                >
                  {starting ? "Starting…" : startLabel(stalePlan, gated, checking)}
                </Button>
              </div>
            </div>

            <div className="nx-day-alt">
              <WorkoutDurationControl
                plan={plan}
                exerciseNames={exerciseNames}
                startToday={startToday}
              />
              <RestTodayControl plan={plan} />
              {offersFreestyle({ kind: "start", plan }) ? <FreestyleStart /> : null}
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}

/**
 * "2 up · 3 hold · 1 first session", counting only verdicts the day has. A step
 * down the lifter earned by rating Hard is counted as that, not as a deload.
 */
function kindSummary(
  prescriptions: readonly (Pick<PrescriptionCopyInput, "kind" | "why"> | null)[],
): string | null {
  const count = (kind: PrescriptionKind) =>
    prescriptions.filter((each) => each?.kind === kind).length;
  const up = count("up");
  const hold = count("hold");
  const stepDown = prescriptions.filter(
    (each) => each !== null && isFeelDrop(each),
  ).length;
  const deload = count("deload") - stepDown;
  const first = count("first");
  const parts = [
    up > 0 ? `${String(up)} up` : null,
    hold > 0 ? `${String(hold)} hold` : null,
    deload > 0 ? `${String(deload)} deload` : null,
    stepDown > 0
      ? `${String(stepDown)} ${stepDown === 1 ? "step" : "steps"} down`
      : null,
    first > 0 ? `${String(first)} first ${first === 1 ? "session" : "sessions"}` : null,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : parts.join(" · ");
}
