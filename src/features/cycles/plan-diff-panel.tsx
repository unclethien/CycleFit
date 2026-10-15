"use client";

import { useState } from "react";

import { Button } from "@/components/nx";
import { actionLabel } from "@/features/reviews/action-copy";
import {
  DIFF_TARGET_FIELDS,
  isShownTargetField,
  type DiffTargetField,
  type DiffTargets,
  type PlanDiff,
  type PlanDiffChange,
  type PlanDiffDay,
  type ShownTargetField,
} from "@/lib/cycles/plan-diff";
import { PROGRESSION_STRATEGY_LABELS } from "@/lib/cycles/labels";
import { ALLOWED_ACTION_KINDS } from "@/lib/reviews/contract";
import { formatLoad, fromKilograms, type EntryUnit } from "@/lib/workouts/load-units";

/**
 * What the cycle being offered does differently from the one just finished.
 *
 * Pure presentation over the diff stored on the draft. Nothing here compares
 * two plans, counts a change or decides what a change means: that was settled
 * when the draft was created, and a panel that recomputed it could disagree
 * with the plan the user is about to approve. The only work done here is
 * turning stored kilograms into the reader's unit and enum values into words.
 *
 * Unchanged exercises are collapsed rather than dropped. A plan that says
 * "three changed" and lists three rows leaves the other nine unaccounted for,
 * and "what did it leave alone" is half of what a person is agreeing to.
 */

/** Where the explanations came from, so a sentence has an author. */
const SOURCE_NOTE: Record<"ai" | "deterministic" | "manual", string> = {
  ai: "Each line carries the model's own reason for the change.",
  deterministic: "Each line carries the standard plan's reason for the change.",
  manual: "Each line carries the reason recorded with the change.",
};

/**
 * Why a plan came from the engine after a model was asked.
 *
 * Said in the panel rather than only logged: a user who pressed "Ask AI" and
 * got the engine's plan is owed the reason, and none of these is something they
 * did wrong.
 */
const FALLBACK_COPY: Record<string, string | undefined> = {
  model_unavailable: "The model was unavailable, so this is the engine's plan.",
  invalid_output: "The model's answer did not parse, so this is the engine's plan.",
  failed_gates:
    "The model's plan failed the safety checks, so this is the engine's plan.",
  asymmetric_previous:
    "Your last cycle's weeks differed, so this is the engine's plan.",
};

/** A reason this build does not have copy for still gets a line. */
const FALLBACK_FALLBACK =
  "The model's plan could not be used, so this is the engine's plan.";

const CHANGE_CHIP: Record<PlanDiffChange["kind"], string> = {
  added: "Added",
  removed: "Removed",
  targets: "Changed",
  kept: "Kept",
  moved: "Moved",
};

/** The chip's tone: added and changed read as the diff's new side, a removal as its old. */
const CHANGE_TONE: Record<PlanDiffChange["kind"], string> = {
  added: "nx-chip nx-chip-up",
  removed: "nx-chip nx-chip-warn",
  targets: "nx-chip nx-chip-up",
  kept: "nx-chip",
  moved: "nx-chip",
};

const DAY_KIND_LABELS: Record<PlanDiffDay["kind"], string> = {
  kept: "Unchanged",
  changed: "Changed",
  added: "New day",
  removed: "Day removed",
  rest_to_workout: "Now a workout",
  workout_to_rest: "Now a rest day",
};

const TARGET_LABELS: Record<ShownTargetField, string> = {
  sets: "Sets",
  repMin: "Min reps",
  repMax: "Max reps",
  targetDurationSeconds: "Time",
  targetLoadKg: "Load",
  progressionStrategy: "Progression",
};

/**
 * The chip for the move a change was made under, from the diff's own text.
 *
 * The stored diff names the action kind as a string, not as the contract's
 * union — a draft written by an older build could name a kind this one has
 * renamed — so an unrecognised kind simply gets no chip instead of putting a
 * wire value on screen. The reason travels with it because a weight cut the
 * lifter earned by tapping Hard is "Down a step", not a deload.
 */
function actionChip(kind: string | null, reason: string | null | undefined) {
  const known = ALLOWED_ACTION_KINDS.find((candidate) => candidate === kind);
  return known === undefined
    ? null
    : actionLabel({ action: known, reasonCode: reason ?? "" });
}

const STRATEGY_LABELS: Record<string, string | undefined> = PROGRESSION_STRATEGY_LABELS;

const NONE = "—";

function formatTarget(
  field: DiffTargetField,
  targets: DiffTargets,
  unit: EntryUnit,
): string {
  if (field === "progressionStrategy") {
    return STRATEGY_LABELS[targets.progressionStrategy] ?? targets.progressionStrategy;
  }
  if (field === "targetLoadKg") {
    return targets.targetLoadKg === null
      ? NONE
      : `${formatLoad(fromKilograms(targets.targetLoadKg, unit))} ${unit}`;
  }
  if (field === "targetDurationSeconds") {
    return targets.targetDurationSeconds === null
      ? NONE
      : `${String(targets.targetDurationSeconds)} s`;
  }
  const value = targets[field];
  return value === null ? NONE : String(value);
}

/** Which fields a card states for a whole bundle: the ones that carry a value. */
function statedFields(targets: DiffTargets): ShownTargetField[] {
  return DIFF_TARGET_FIELDS.filter(isShownTargetField).filter((field) =>
    field === "progressionStrategy" ? true : targets[field] !== null,
  );
}

function TargetRow({
  label,
  before,
  after,
}: {
  label: string;
  before: string | null;
  after: string;
}) {
  return (
    <div className="nx-change-row">
      <dt>{label}</dt>
      <dd>
        {before === null ? null : (
          <>
            <span className="nx-change-was">{before}</span>
            {" → "}
          </>
        )}
        <span className="nx-change-now">{after}</span>
      </dd>
    </div>
  );
}

function ChangeTargets({ change, unit }: { change: PlanDiffChange; unit: EntryUnit }) {
  if (change.kind === "kept") return null;

  if (change.kind === "moved") {
    return (
      <dl className="nx-change-fields">
        <TargetRow
          label="Day"
          before={`Day ${String(change.fromDayOffset + 1)}`}
          after={`Day ${String(change.toDayOffset + 1)}`}
        />
      </dl>
    );
  }

  if (change.kind === "added") {
    return (
      <dl className="nx-change-fields">
        {statedFields(change.after).map((field) => (
          <TargetRow
            key={field}
            label={TARGET_LABELS[field]}
            before={null}
            after={formatTarget(field, change.after, unit)}
          />
        ))}
      </dl>
    );
  }

  if (change.kind === "removed") {
    return (
      <dl className="nx-change-fields">
        {statedFields(change.before).map((field) => (
          <TargetRow
            key={field}
            label={TARGET_LABELS[field]}
            before={null}
            after={formatTarget(field, change.before, unit)}
          />
        ))}
      </dl>
    );
  }

  return (
    <dl className="nx-change-fields">
      {change.fields.filter(isShownTargetField).map((field) => (
        <TargetRow
          key={field}
          label={TARGET_LABELS[field]}
          before={formatTarget(field, change.before, unit)}
          after={formatTarget(field, change.after, unit)}
        />
      ))}
    </dl>
  );
}

function ChangeRow({ change, unit }: { change: PlanDiffChange; unit: EntryUnit }) {
  const chip =
    change.kind === "targets" || change.kind === "kept"
      ? actionChip(change.allowedActionKind, change.allowedActionReason)
      : null;
  const explanation = change.kind === "removed" ? null : change.explanation;
  /**
   * An exercise the user approved in their inbox, said out loud.
   *
   * Only an addition can carry it: nothing else in a fortnight introduces an
   * exercise, and a diff written before the field existed simply has no source
   * and gets no chip rather than an "unknown" one.
   */
  const fromInbox = change.kind === "added" && change.sourceType === "inspiration";
  /**
   * An accessory rotated because the fortnight had gone stale, said out loud.
   *
   * Same rule as the inbox chip: only an addition can carry it, and the row's
   * own explanation names the exercise it replaced, so the chip says why the
   * plan changed rather than repeating what changed.
   */
  const refreshed = change.kind === "added" && change.sourceType === "refresh";

  return (
    <li className="nx-change" data-testid={`plan-diff-change-${change.exerciseId}`}>
      <div className="nx-change-head">
        <span className="nx-change-name">{change.name}</span>
        <span className={CHANGE_TONE[change.kind]}>{CHANGE_CHIP[change.kind]}</span>
        {chip === null ? null : <span className="nx-chip">{chip}</span>}
        {fromInbox ? <span className="nx-chip nx-chip-up">From your inbox</span> : null}
        {refreshed ? (
          <span className="nx-chip nx-chip-up" data-testid="plan-diff-refreshed">
            Refreshed for variety
          </span>
        ) : null}
      </div>
      <ChangeTargets change={change} unit={unit} />
      {explanation === null || explanation === "" ? null : (
        <p className="nx-change-why">{explanation}</p>
      )}
    </li>
  );
}

/**
 * A targets card whose every changed field is one no screen shows would be a
 * heading over an empty list. A diff stored when an effort target was still a
 * plan field can hold exactly that, so the card is left out.
 */
function isVisible(change: PlanDiffChange): boolean {
  return change.kind !== "targets" || change.fields.some(isShownTargetField);
}

function DayCard({
  day,
  changes,
  unit,
}: {
  day: PlanDiffDay;
  changes: PlanDiffChange[];
  unit: EntryUnit;
}) {
  return (
    <section
      className="nx-change-day"
      aria-label={`Day ${String(day.dayOffset + 1)}`}
      data-testid={`plan-diff-day-${String(day.dayOffset)}`}
    >
      <h3 className="nx-change-dayhead">
        Day {day.dayOffset + 1}
        <span className="nx-label">{DAY_KIND_LABELS[day.kind]}</span>
      </h3>
      <ul className="nx-change-list">
        {changes.map((change) => (
          <ChangeRow
            key={`${change.kind}-${change.exerciseId}`}
            change={change}
            unit={unit}
          />
        ))}
      </ul>
    </section>
  );
}

/** The counts, in the order a person asks about them. */
function summaryChips(summary: PlanDiff["summary"]): string[] {
  const chips: string[] = [];
  if (summary.changed > 0) chips.push(`${String(summary.changed)} changed`);
  if (summary.added > 0) chips.push(`${String(summary.added)} added`);
  if (summary.removed > 0) chips.push(`${String(summary.removed)} removed`);
  if (summary.moved > 0) chips.push(`${String(summary.moved)} moved`);
  if (summary.kept > 0) chips.push(`${String(summary.kept)} unchanged`);
  return chips.length === 0 ? ["Nothing changed"] : chips;
}

export function PlanDiffPanel({
  diff,
  unit,
  warnings,
  source,
  fallbackReason = null,
  heading = "Changes from your last cycle",
  note,
}: {
  diff: PlanDiff;
  unit: EntryUnit;
  /** The draft's own warnings — what it could not honour. */
  warnings: string[];
  source: "ai" | "deterministic" | "manual";
  /** Set when a model was asked and the engine answered instead. */
  fallbackReason?: string | null;
  /** What the panel is a comparison against, when it is not the last cycle. */
  heading?: string;
  /**
   * The line under the counts. Left out, it says where the explanations came
   * from; null drops it, for a change that carries none.
   */
  note?: string | null;
}) {
  const [showKept, setShowKept] = useState(false);

  const days = diff.days
    .map((day) => ({
      day,
      changes: day.changes.filter(
        (change) => isVisible(change) && (showKept || change.kind !== "kept"),
      ),
    }))
    .filter((entry) => entry.changes.length > 0);

  return (
    <section className="nx-box" aria-label={heading} data-testid="plan-diff">
      <h2 className="nx-box-head">{heading}</h2>

      <div className="nx-changes-intro">
        {/* Wrapping, not scrolling: a count that scrolled out of sight is a
            change the user was never told about. */}
        <div className="flex flex-wrap gap-1.5" data-testid="plan-diff-summary">
          {summaryChips(diff.summary).map((chip) => (
            <span className="nx-label" key={chip}>
              {chip}
            </span>
          ))}
        </div>

        {fallbackReason === null ? null : (
          <p data-testid="plan-diff-fallback">
            {FALLBACK_COPY[fallbackReason] ?? FALLBACK_FALLBACK}
          </p>
        )}

        {note === null ? null : (
          <p className="text-nx-muted">{note ?? SOURCE_NOTE[source]}</p>
        )}
      </div>

      {days.map((entry) => (
        <DayCard
          key={entry.day.dayOffset}
          day={entry.day}
          changes={entry.changes}
          unit={unit}
        />
      ))}

      {diff.summary.kept === 0 ? null : (
        <Button
          variant="ghost"
          size="sm"
          className="nx-changes-toggle"
          onClick={() => setShowKept((shown) => !shown)}
          data-testid="plan-diff-kept-toggle"
        >
          {showKept
            ? `Hide ${String(diff.summary.kept)} unchanged`
            : `${String(diff.summary.kept)} unchanged`}
        </Button>
      )}

      {warnings.length === 0 ? null : (
        <ul className="nx-changes-warnings" data-testid="plan-diff-warnings">
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
