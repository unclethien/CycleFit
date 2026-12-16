"use client";

import { useEffect, useRef } from "react";

import { Icon } from "@/components/icon";
import { Row } from "@/components/nx";
import { openSheet, type SheetHandle } from "@/features/ui/sheet-store";
import { estimateDayMinutes } from "@/domain/planning/estimate-duration";
import { bucketForSlug } from "@/domain/planning/pattern-slugs";
import { planWeeks } from "@/lib/cycles/cycle-length";
import { dayDate, exerciseLine, groupTitle } from "@/lib/cycles/describe";
import { PROGRESSION_STRATEGY_LABELS } from "@/lib/cycles/labels";
import type { UnitSystem } from "@/lib/workouts/load-units";
import type { EditableCycle, EditableDay } from "@/server/repositories/cycle-editor";

import { dayIndexes, weekRange } from "./cycle-editor-values";
import { dayHeadingId } from "./day-navigation";
import { PlanExerciseSheet } from "./plan-exercise-sheet";

/**
 * A live or finished cycle, read top to bottom as a record.
 *
 * The same rail of weeks and days the draft editor draws, but with nothing to
 * type into: sessions are logged against these rows, and the plan is changed
 * through the Change plan menu. Each exercise is a button that opens its
 * details in a sheet, and every value is drawn at full contrast because none of
 * it is waiting to be edited.
 */
export function PlanRecord({
  cycle,
  unitSystem,
}: {
  cycle: EditableCycle;
  unitSystem: UnitSystem;
}) {
  const weeks = planWeeks(cycle.days.length);
  const days = new Map(cycle.days.map((day) => [day.dayOffset, day]));

  // A sheet left open over a plan that has moved on (a swap or a rewrite
  // refreshes the page) would describe rows that are no longer there.
  const open = useRef<SheetHandle | null>(null);
  useEffect(() => () => open.current?.close(), []);

  return (
    <div className="grid gap-4" data-testid="plan-record">
      <section className="nx-box">
        <h2 className="nx-box-head">Dates and goal</h2>
        <Row
          title="Starts on"
          value={
            <time dateTime={cycle.startsOn} data-testid="starts-on-value">
              {dayDate(cycle.startsOn, 0)}
            </time>
          }
        />
        {cycle.goal ? (
          <Row
            title="Goal"
            value={<span data-testid="cycle-goal-value">{cycle.goal}</span>}
          />
        ) : null}
      </section>

      {weeks.map((week, index) => {
        const range = weekRange(cycle.startsOn, week);
        return (
          <section
            key={week.first}
            className="nx-week"
            aria-label={`Week ${index + 1}`}
            data-testid="plan-week"
          >
            <h2 className="nx-week-head">
              Week {index + 1}
              {range === null ? null : <span> · {range}</span>}
            </h2>
            <ol className="nx-rail">
              {dayIndexes(week).map((dayIndex) => {
                const day = days.get(dayIndex);
                return day === undefined ? null : (
                  <RecordDay
                    key={dayIndex}
                    day={day}
                    dayIndex={dayIndex}
                    startsOn={cycle.startsOn}
                    unitSystem={unitSystem}
                    onOpen={(handle) => {
                      open.current = handle;
                    }}
                  />
                );
              })}
            </ol>
          </section>
        );
      })}
    </div>
  );
}

function RecordDay({
  day,
  dayIndex,
  startsOn,
  unitSystem,
  onOpen,
}: {
  day: EditableDay;
  dayIndex: number;
  startsOn: string;
  unitSystem: UnitSystem;
  onOpen: (handle: SheetHandle) => void;
}) {
  const date = dayDate(startsOn, dayIndex);
  const groupIndexById = new Map(day.groups.map((group, index) => [group.id, index]));

  // The row that opens each group's bracket, and nothing else: a group no
  // exercise belongs to says nothing in a record.
  const bracketRowByGroupId = new Map<string, number>();
  day.exercises.forEach((exercise, index) => {
    const groupId = exercise.groupId;
    if (groupId === null || !groupIndexById.has(groupId)) return;
    if (!bracketRowByGroupId.has(groupId)) bracketRowByGroupId.set(groupId, index);
  });

  const minutes = day.isRest
    ? null
    : estimateDayMinutes({
        groups: day.groups.map((group) => ({
          id: group.id,
          kind: group.kind,
          restSecondsAfter: group.restSecondsAfter,
        })),
        exercises: day.exercises.map((exercise) => ({
          ...exercise,
          laterality: exercise.laterality,
          patternBucket: bucketForSlug(exercise.primaryPatternSlug),
        })),
      });

  return (
    <li
      className="nx-rail-day"
      data-state={day.isRest ? "rest" : day.exercises.length > 0 ? "planned" : "empty"}
    >
      <span className="nx-rail-node" aria-hidden="true" />
      <section
        className="nx-dayedit"
        data-rest={day.isRest || undefined}
        aria-label={`Day ${dayIndex + 1}`}
        data-testid={`day-card-${dayIndex}`}
      >
        <div className="nx-dayedit-head">
          <h3
            className="nx-dayedit-title"
            id={dayHeadingId(dayIndex)}
            tabIndex={-1}
            data-plan-day={dayIndex}
          >
            Day {dayIndex + 1}
            {date ? <span> · {date}</span> : null}
          </h3>
          {day.isRest ? <span className="nx-record-rest">Rest day</span> : null}
        </div>

        {day.isRest ? null : (
          <>
            {day.name ? (
              <p
                className="nx-dayedit-name nx-record-name"
                data-testid={`day-name-${dayIndex}`}
              >
                {day.name}
              </p>
            ) : null}

            {day.exercises.length > 0 ? (
              <ul className="nx-dayedit-list">
                {day.exercises.map((exercise, exerciseIndex) => {
                  const groupIndex =
                    exercise.groupId === null
                      ? undefined
                      : groupIndexById.get(exercise.groupId);
                  const group =
                    groupIndex === undefined ? undefined : day.groups[groupIndex];
                  const strategy = exercise.progressionStrategy;
                  const note = exercise.loadSourceNote;
                  const sourceLine =
                    note != null && Number(exercise.targetLoadKg) === note.loadKg
                      ? note.text
                      : null;
                  const targetLine = exerciseLine(
                    exercise,
                    unitSystem,
                    "No targets set",
                  );
                  const spokenTarget = exerciseLine(
                    exercise,
                    unitSystem,
                    "No targets set",
                    "spoken",
                  );
                  const strategyLabel =
                    strategy === "manual"
                      ? null
                      : (PROGRESSION_STRATEGY_LABELS[
                          strategy as keyof typeof PROGRESSION_STRATEGY_LABELS
                        ] ?? strategy);

                  return (
                    <li
                      key={exercise.id}
                      data-grouped={group !== undefined || undefined}
                    >
                      {group !== undefined &&
                      groupIndex !== undefined &&
                      bracketRowByGroupId.get(group.id) === exerciseIndex ? (
                        <p className="nx-dayedit-group">
                          <Icon name="link" />
                          {groupTitle(group, groupIndex)}
                        </p>
                      ) : null}
                      <Row
                        className="nx-dayedit-ex"
                        title={
                          <span
                            data-testid={`exercise-name-${dayIndex}-${exerciseIndex}`}
                          >
                            {exercise.exerciseName}
                          </span>
                        }
                        subtitle={
                          <>
                            {targetLine}
                            {strategyLabel === null ? null : (
                              <span className="nx-label">{strategyLabel}</span>
                            )}
                            {sourceLine === null ? null : (
                              <span
                                className="block text-nx-muted"
                                data-testid={`exercise-load-source-${dayIndex}-${exerciseIndex}`}
                              >
                                {sourceLine}
                              </span>
                            )}
                          </>
                        }
                        accessory="chevron"
                        // The words the row shows, in order and kept apart, so
                        // the name starts with the exercise and carries its
                        // target rather than hiding it behind "details".
                        aria-label={[
                          exercise.exerciseName,
                          spokenTarget,
                          strategyLabel,
                          sourceLine,
                        ]
                          .filter((part) => part !== null)
                          .join(", ")}
                        onClick={() =>
                          onOpen(
                            openSheet((close) => (
                              <PlanExerciseSheet
                                exercise={exercise}
                                group={group}
                                groupIndex={groupIndex ?? 0}
                                unitSystem={unitSystem}
                                loadNote={sourceLine}
                                close={close}
                              />
                            )),
                          )
                        }
                        testId={`exercise-row-${dayIndex}-${exerciseIndex}`}
                      />
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="nx-dayedit-empty">No exercises.</p>
            )}

            {/* A day with nothing on it has no time to estimate. */}
            {day.exercises.length > 0 ? (
              <div className="nx-dayedit-foot">
                <p
                  className="nx-dayedit-estimate"
                  data-testid={`day-estimate-${dayIndex}`}
                >
                  Estimated {minutes} minutes, with warm-up and setup; a busy gym may
                  add to it.
                </p>
              </div>
            ) : null}
          </>
        )}
      </section>
    </li>
  );
}
