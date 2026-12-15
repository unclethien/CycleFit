"use client";

import type { Ref } from "react";

import { Icon } from "@/components/icon";
import { Button, Media } from "@/components/nx";
import { TargetText } from "@/components/target-text";
import { ItemMenu, type ItemMenuAction } from "@/components/ui/item-menu";
import type { ExerciseLog } from "@/features/workouts/exercise-card-types";
import { revealSetRow } from "@/features/workouts/reveal-unit";
import { columnFor, FIELD_HEADINGS } from "@/features/workouts/set-row-fields";
import type { PrescriptionKind } from "@/domain/progression/next-prescription";
import type { EntryUnit } from "@/lib/workouts/load-units";
import type { MeasuredField } from "@/lib/workouts/set-entry";

/**
 * The parts of an exercise box that only draw: the grey header, the diff of what
 * changed since last time, the notes, the column headings and the foot. Every
 * value they show is worked out once by `ExerciseCard` and handed down, so two
 * parts cannot disagree about it.
 */

/**
 * The engine's verdict as a pill. Up takes the ramp, because it is more work;
 * a deload is set apart without a hue of its own, since red is reserved for
 * the diff's old value.
 */
export const CHIP_CLASS: Record<PrescriptionKind, string> = {
  first: "nx-chip",
  up: "nx-chip nx-chip-up",
  hold: "nx-chip",
  deload: "nx-chip nx-chip-warn",
  off: "nx-chip",
};

/** The exercise's name and target in the grey header, with its one menu. */
export function ExerciseHead({
  logId,
  name,
  partnerLabel,
  partnerName,
  verdict,
  headTarget,
  headTargetSpoken,
  finished,
  folded,
  onToggleFold,
  menuActions,
}: {
  logId: string;
  name: string;
  /** `A1`, `A2` … when this exercise is a partner in a superset or circuit. */
  partnerLabel: string | null;
  /** The chip in full for a screen reader: `Superset Triceps, exercise 1 of 2`. */
  partnerName: string | null;
  /** The engine's verdict pill, or null when there is none. */
  verdict: { kind: PrescriptionKind; label: string } | null;
  headTarget: string;
  /** The same line for a screen reader, in words. */
  headTargetSpoken: string;
  finished: boolean;
  folded: boolean;
  onToggleFold: () => void;
  menuActions: ItemMenuAction[];
}) {
  return (
    <div className="nx-box-head nx-ex-head">
      {folded ? (
        <span className="nx-ex-mark" aria-hidden="true">
          <Icon name="check" />
        </span>
      ) : null}
      <div className="nx-ex-headmain">
        {/*
          Its own test id because a candidate's label in the substitute
          sheet could otherwise satisfy an assertion on the whole box.
        */}
        {/* Focusable by script only: Next hands focus to the new exercise's name. */}
        <h2 className="nx-ex-name" tabIndex={-1} data-testid={`exercise-name-${logId}`}>
          {partnerLabel === null ? null : (
            <span
              className="nx-chip nx-chip-partner"
              aria-hidden="true"
              data-testid={`partner-${logId}`}
            >
              {partnerLabel}
            </span>
          )}
          {partnerName === null ? null : (
            <span className="sr-only">{`${partnerName}: `}</span>
          )}
          {verdict === null ? null : (
            <span
              className={CHIP_CLASS[verdict.kind]}
              data-testid={`prescription-${logId}`}
            >
              {verdict.label}
            </span>
          )}
          {name}
        </h2>
        {headTarget === "" ? null : (
          <p
            className="nx-ex-sub tabular-nums"
            data-testid={`exercise-target-${logId}`}
          >
            <TargetText text={headTarget} spoken={headTargetSpoken} />
          </p>
        )}
      </div>
      {finished ? (
        <button
          type="button"
          className="nx-ex-fold"
          aria-expanded={!folded}
          onClick={onToggleFold}
        >
          <Icon name={folded ? "chevronDown" : "chevronUp"} />
          <span className="sr-only">{folded ? "Show sets" : "Hide sets"}</span>
        </button>
      ) : null}
      <ItemMenu item={name} actions={menuActions} testId={`menu-${logId}`} />
    </div>
  );
}

/** The exercise animation, minimizable here only. */
export function ExerciseMedia({
  logId,
  name,
  gifPath,
  imagePath,
  compact,
}: {
  logId: string;
  name: string;
  /** The exercise animation, from the snapshot. Null for most exercises. */
  gifPath: string | null;
  /** Its still frame, shown when the animation is paused. */
  imagePath: string | null;
  /** Half size inside a superset, where two movements share the screen. */
  compact: boolean;
}) {
  return (
    <div className="nx-ex-media">
      <Media
        gifPath={gifPath}
        imagePath={imagePath}
        alt={name}
        compact={compact}
        minimizable
        testId={`exercise-media-${logId}`}
      />
    </div>
  );
}

/**
 * What changed, drawn as a diff: last time as the old line, then the reason for
 * today's target, which opens in full on a tap.
 */
export function ExerciseDiff({
  logId,
  previousCopy,
  whyLine,
  hasVerdict,
  onOpenWhy,
}: {
  logId: string;
  previousCopy: string | null;
  whyLine: string | null;
  /** Whether a verdict pill is beside the name for the sentence to explain. */
  hasVerdict: boolean;
  onOpenWhy: () => void;
}) {
  return (
    <div className="nx-diff tabular-nums">
      {previousCopy === null ? null : (
        <div className="nx-diff-line" data-kind="del" data-testid={`previous-${logId}`}>
          <i aria-hidden="true">−</i>
          <span>Last time: {previousCopy}</span>
        </div>
      )}
      {whyLine === null ? null : (
        <button
          type="button"
          className="nx-diff-why"
          data-testid={`why-${logId}`}
          onClick={onOpenWhy}
        >
          {/* Beside a verdict chip the sentence explains it; with none it is a wall of text, so the sheet holds it. */}
          <span>{hasVerdict ? whyLine : "Why this target"}</span>
          <Icon name="chevronRight" />
        </button>
      )}
    </div>
  );
}

/**
 * Facts about the exercise, not about a control. Pain blocks progression (§17)
 * and nothing here diagnoses it. Once substituted the wording says SLOT: the
 * flag stays on the slot through a swap, and "this exercise" would then name one
 * nobody performed.
 */
export function ExerciseNotes({
  log,
  retired,
}: {
  log: Pick<ExerciseLog, "id" | "painFlag" | "substituted" | "substitutionReason">;
  retired: boolean;
}) {
  return (
    <>
      {log.painFlag ? (
        <p
          className="nx-ex-note"
          data-tone="flag"
          data-testid={`pain-flagged-${log.id}`}
        >
          <Icon name="flag" />
          {log.substituted
            ? "Pain flagged earlier in this slot. It will not be progressed."
            : "Pain flagged. This exercise will not be progressed."}
        </p>
      ) : null}

      {retired ? (
        <p className="nx-ex-note" data-testid={`retired-${log.id}`}>
          This exercise has been retired from the library. You can still log it, or
          substitute it from the menu.
        </p>
      ) : null}

      {/* A renamed box would leave a substitution looking like a mistake. */}
      {log.substituted ? (
        <p className="nx-ex-note" data-testid={`substituted-${log.id}`}>
          Substituted
          {log.substitutionReason ? `: ${log.substitutionReason}` : null}
        </p>
      ) : null}
    </>
  );
}

/**
 * The way to the superset partner whose turn it is, shown only right after a
 * set was completed: its name, and the set its row is for.
 *
 * Under the card's head and outside its folding body, so a partner that folds
 * on its last set keeps the way to the next one. Announced: the user has just
 * tapped a check and may be watching the rest bar. A button, because the
 * partner's row is usually off the screen: one tap goes there instead of a long
 * scroll between efforts. Its arrow points the way the row lies.
 */
export function ExerciseCue({
  logId,
  name,
  setId,
  upward,
  buttonRef,
}: {
  logId: string;
  name: string | null;
  setId: string | null;
  upward: boolean;
  buttonRef: Ref<HTMLButtonElement>;
}) {
  return (
    <div className="nx-ex-cue" aria-live="polite">
      {name === null || setId === null ? null : (
        <Button
          ref={buttonRef}
          variant="tinted"
          size="sm"
          trailingIcon={upward ? "chevronUp" : "chevronDown"}
          data-testid={`cue-${logId}`}
          onClick={() => revealSetRow(setId)}
        >
          {`Next: ${name}`}
        </Button>
      )}
    </div>
  );
}

/** The heading line over the set rows, where they share one set of columns. */
export function SetColumnHeadings({
  logId,
  measured,
  unit,
  timeable,
}: {
  logId: string;
  measured: readonly MeasuredField[];
  unit: EntryUnit;
  timeable: boolean;
}) {
  return (
    <div className="nx-set-cols" aria-hidden="true" data-testid={`set-cols-${logId}`}>
      <span className="nx-set-n">Set</span>
      <span className="nx-set-last">Last</span>
      <span className="nx-set-cells">
        {measured.map((field) => (
          <span key={field} className="nx-set-cell" data-col={columnFor(field)}>
            {FIELD_HEADINGS[field](unit)}
          </span>
        ))}
      </span>
      {timeable ? <span className="nx-set-go" /> : null}
      <span className="nx-set-check">
        <Icon name="check" />
      </span>
    </div>
  );
}

/** Add a set, under the sets. */
export function ExerciseFoot({
  logId,
  addDisabled,
  onAdd,
}: {
  logId: string;
  addDisabled: boolean;
  onAdd: () => void;
}) {
  return (
    <div className="nx-ex-foot">
      <Button
        variant="ghost"
        size="sm"
        icon="plus"
        data-testid={`add-set-${logId}`}
        disabled={addDisabled}
        onClick={onAdd}
      >
        Add set
      </Button>
    </div>
  );
}

/**
 * The way on from a finished exercise: Next exercise, or Finish workout on the
 * last one, in the same place.
 *
 * Outside the folding body, so folding the card after its last rating keeps
 * it: the next step stays where the last tick left the thumb, and "Finish
 * workout early" further down never ends up in its place.
 */
export function ExerciseOnward({
  logId,
  onNext,
  onFinish,
  buttonRef,
}: {
  logId: string;
  onNext: (() => void) | null;
  onFinish: (() => void) | null;
  buttonRef: Ref<HTMLButtonElement>;
}) {
  if (onNext === null && onFinish === null) return null;

  return (
    <div className="nx-ex-onward">
      {onNext !== null ? (
        <Button
          ref={buttonRef}
          variant="primary"
          size="sm"
          icon="chevronRight"
          data-testid={`next-exercise-${logId}`}
          onClick={onNext}
        >
          Next exercise
        </Button>
      ) : (
        <Button
          ref={buttonRef}
          variant="primary"
          size="sm"
          icon="flag"
          data-testid={`card-finish-${logId}`}
          onClick={onFinish ?? undefined}
        >
          Finish workout
        </Button>
      )}
    </div>
  );
}
