"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useFormContext } from "react-hook-form";

import { Icon } from "@/components/icon";
import { FieldError, TextField } from "@/components/nx";
import type { SheetHandle } from "@/features/ui/sheet-store";
import type { PlanWeek } from "@/lib/cycles/cycle-length";
import { formatDateRange } from "@/lib/cycles/describe";
import type { CyclePlanInput } from "@/lib/cycles/plan-input";
import type { UnitSystem } from "@/lib/workouts/load-units";
import type { EditableCycle } from "@/server/repositories/cycle-editor";

import { dayIndexes, weekRange } from "./cycle-editor-values";
import { DayCard } from "./day-card";
import type { NamedExercise } from "./use-exercise-lookups";

/**
 * The drawn sections of the cycle editor, each reading the form through
 * `FormProvider` where it needs a field. The editor owns the form, the saves
 * and the guard against two operations at once; these only show what it hands
 * them.
 */

export function CycleEditorHeader({
  isNew,
  status,
  isDraft,
  startsOn,
  endsOn,
  dayCount,
  changeMenu,
}: {
  isNew: boolean;
  status: EditableCycle["status"] | undefined;
  isDraft: boolean;
  startsOn: string | undefined;
  endsOn: string | null;
  dayCount: number;
  changeMenu: ReactNode;
}) {
  return (
    <header className="nx-pagehdr">
      <Link href="/plan" className="nx-iconbtn" aria-label="Back to plan">
        <Icon name="chevronLeft" />
      </Link>
      <div>
        <h1>{isNew ? "New cycle" : "Cycle"}</h1>
        <p className="nx-pagehdr-sub">
          {startsOn && endsOn ? formatDateRange(startsOn, endsOn) : `${dayCount} days`}
        </p>
      </div>
      {/* Said on the draft itself, so "start" reads as the thing that has
            not happened yet rather than as one of two ways to save. The
            hollow dot is a day not yet trained. */}
      {isDraft ? (
        <span className="nx-label" data-testid="draft-status">
          <i />
          Not started yet
        </span>
      ) : null}
      {status === "active" ? changeMenu : null}
    </header>
  );
}

export function DatesAndGoalBox({
  firstCycle,
  isDraft,
  dayCount,
  onStartDateChange,
}: {
  firstCycle: boolean;
  isDraft: boolean;
  dayCount: number;
  onStartDateChange: (next: string) => void;
}) {
  const form = useFormContext<CyclePlanInput>();

  return (
    <section className="nx-box">
      <h2 className="nx-box-head">Dates and goal</h2>
      <div className="nx-form">
        <div className="nx-field">
          <label className="nx-field-label" htmlFor="starts-on-input">
            Starts on
          </label>
          <TextField
            id="starts-on-input"
            type="date"
            data-testid="starts-on-input"
            {...form.register("startsOn", {
              onChange: (event: { target: { value: string } }) => {
                onStartDateChange(event.target.value);
              },
            })}
          />
          <FieldError
            message={form.formState.errors.startsOn?.message}
            testId="starts-on-error"
          />
        </div>
        <div className="nx-field">
          <label className="nx-field-label" htmlFor="cycle-goal-input">
            Goal for this cycle (optional)
          </label>
          <TextField
            id="cycle-goal-input"
            type="text"
            placeholder="e.g. Base building"
            data-testid="cycle-goal-input"
            {...form.register("goal")}
          />
        </div>
        <p className="nx-form-note" data-testid="cycle-length-note">
          {firstCycle && isDraft
            ? "A first cycle ends on a Sunday, so the next one starts on a Monday. If a new start date changes its length, every day is rebuilt from the plan's last week, and changes made only to earlier days are lost."
            : `${dayCount} days from the start date.`}
        </p>
      </div>
    </section>
  );
}

/**
 * The cycle as a history read top to bottom: each plan week a rail, each day a
 * node on it, the workout days boxes off it.
 */
export function PlanWeeks({
  weeks,
  layout,
  startsOn,
  unitSystem,
  exerciseNames,
  lateralities,
  modalities,
  assisteds,
  loadNotes,
  rowProblems,
  patternSlugs,
  onOpenSheet,
  onNameExercise,
}: {
  weeks: readonly PlanWeek[];
  /** Bumped when the days are laid again, so every card remounts on the new days. */
  layout: number;
  startsOn: string | undefined;
  unitSystem: UnitSystem;
  exerciseNames: Map<string, string>;
  lateralities: Map<string, string | null>;
  modalities: Map<string, string | null>;
  assisteds: Map<string, boolean>;
  loadNotes: ReadonlyMap<string, { text: string; loadKg: number }>;
  /** Why the server last refused each row, by planned-exercise id. */
  rowProblems: ReadonlyMap<string, string>;
  patternSlugs: Map<string, string | null>;
  onOpenSheet: (handle: SheetHandle) => void;
  onNameExercise: (exercise: NamedExercise) => void;
}) {
  return weeks.map((week, index) => {
    const range = weekRange(startsOn, week);
    return (
      <section
        key={`${layout}-${week.first}`}
        className="nx-week"
        aria-label={`Week ${index + 1}`}
        data-testid="plan-week"
      >
        <h2 className="nx-week-head">
          Week {index + 1}
          {range === null ? null : <span> · {range}</span>}
        </h2>
        <ol className="nx-rail">
          {dayIndexes(week).map((dayIndex) => (
            <DayCard
              key={`${layout}-${dayIndex}`}
              dayIndex={dayIndex}
              startsOn={startsOn ?? ""}
              unitSystem={unitSystem}
              exerciseNames={exerciseNames}
              lateralities={lateralities}
              modalities={modalities}
              assisteds={assisteds}
              loadNotes={loadNotes}
              rowProblems={rowProblems}
              patternSlugs={patternSlugs}
              onOpenSheet={onOpenSheet}
              onNameExercise={onNameExercise}
            />
          ))}
        </ol>
      </section>
    );
  });
}
