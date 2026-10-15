"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import {
  Button,
  FieldError,
  NumberField,
  Row,
  Segmented,
  TextField,
  type SegmentedOption,
} from "@/components/nx";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { queueCheckin } from "@/features/today/checkin-operation";
import { useCheckinDay } from "@/features/today/checkin-local-state";
import { CheckinPrompt } from "@/features/today/checkin-prompt";
import { useCheckinProjection } from "@/features/today/use-checkin-projection";
import { FivePointScaleField, SCALE_COPY } from "@/features/forms/five-point-scale";
import { openSheet } from "@/features/ui/sheet-store";
import {
  CHECKIN_FIELDS,
  mergeCheckinDraft,
  type CheckinField,
  type CheckinProjection,
} from "@/lib/checkins/projection";
import type { PendingOpStatus } from "@/lib/offline/db";
import type { SyncEngineState } from "@/lib/offline/sync-engine";
import { SYNC_STATUS_LABELS } from "@/lib/offline/sync-status";
import { checkinKeys } from "@/lib/query/keys";
import {
  editCheckinAnswer,
  emptyCheckinEdits,
  isBodyweightInRange,
  MAX_CHECKIN_NOTE_LENGTH,
  toCheckinPatch,
  type CheckinEdits,
  type TypedBodyweight,
} from "@/lib/workouts/checkin-form";
import { fromKilograms, type EntryUnit } from "@/lib/workouts/load-units";

/**
 * The daily check-in (PRODUCT_SPEC §14): a card or a row on Today, either of
 * which opens the same sheet. Unanswered and undismissed for the day it is the
 * recommendation card, because a row at the bottom of Today was answered
 * rarely; answered or waved off it is the row, which is what still carries the
 * queue's status and still opens the sheet for a correction.
 *
 * The first surface that writes through the offline queue rather than posting
 * directly: OFFLINE_SYNC.md §4 requires every mutation to reach Dexie BEFORE the
 * network, so a check-in typed in a gym basement is durable the moment it is
 * submitted and the drain delivers it whenever there is a connection.
 *
 * That is also why there is no mutation and no success toast tied to a response.
 * The honest report is the queue's own status — claiming "Saved" for something
 * that only exists on the phone is exactly what PRODUCT_SPEC §14 forbids. The
 * row carries that status, because the row is what stays on screen once the
 * sheet has closed.
 *
 * The sheet is an editor over what the day already holds, not a blank form: it
 * shows the day's answers as `useCheckinProjection` knows them and saves only
 * what the person changed (`toCheckinPatch`). The same `(user, date)` row is
 * written by the Stats and logger weigh-ins too, so a save that echoed every
 * field back would overwrite whatever they, or a queued correction, put there.
 */

const SCALES = [
  { name: "energy", ...SCALE_COPY.energy },
  { name: "soreness", ...SCALE_COPY.soreness },
  { name: "sleepQuality", ...SCALE_COPY.sleepQuality },
] as const;

const UNIT_OPTIONS: readonly SegmentedOption<EntryUnit>[] = [
  { value: "kg", label: "kg" },
  { value: "lb", label: "lb" },
];

/**
 * What the sheet says about answers it could not load. Plain and short: the
 * person needs to know that a blank here is not a blank on the server, and
 * that leaving it alone is safe.
 */
export const CHECKIN_COPY = {
  loading: "Loading your answers…",
  unavailable:
    "Your earlier answers could not be loaded. Only what you change is saved; the rest stays as it was.",
  retry: "Try again",
  unchanged: "Unchanged",
  blocked: "A check-in that did not sync is holding this one back.",
  weightKept: "Leaving this empty keeps any weight already recorded.",
} as const;

export function CheckinSection({
  date,
  unitSystem,
}: {
  /** The user's local calendar date — one check-in per day. */
  date: string;
  unitSystem: "imperial" | "metric";
}) {
  const { state, queueOwnerId } = useSyncEngine();
  const { done, skipped, markDone, skipToday } = useCheckinDay(queueOwnerId, date);
  /**
   * The engine's word from before a save it could not re-read the queue after.
   * While that is still its latest word, an empty-queue "Saved" is about a
   * queue without the check-in just written, so the row says "Pending sync"
   * instead. Any notification replaces the state object, and with it this.
   */
  const [unrefreshed, setUnrefreshed] = useState<SyncEngineState | null>(null);
  const status =
    unrefreshed === state && state.status === "saved"
      ? SYNC_STATUS_LABELS.pending
      : SYNC_STATUS_LABELS[state.status];

  function open(): void {
    openSheet((close) => (
      <CheckinForm
        date={date}
        unitSystem={unitSystem}
        queued={done}
        onQueued={(stale) => {
          setUnrefreshed(stale);
          markDone();
          close();
        }}
      />
    ));
  }

  /**
   * Unanswered and undismissed, the check-in is a recommendation rather than a
   * row to notice. Once either is true it collapses to that one row, with no
   * heading of its own, so the answers can still be updated and the queue's own
   * status is still on screen.
   */
  if (!done && !skipped) {
    return <CheckinPrompt onOpen={open} onSkip={skipToday} />;
  }

  return (
    <section className="nx-box" aria-label="Check-in" data-testid="checkin-section">
      <Row
        icon="heart"
        title="How are you today?"
        subtitle={
          done ? "Tap to update your answers" : "Energy, soreness, sleep, bodyweight"
        }
        value={<span data-testid="checkin-sync-status">{done ? status : ""}</span>}
        accessory="chevron"
        onClick={open}
        testId="checkin"
      />
    </section>
  );
}

/**
 * The queue's word on one field, in the labels OFFLINE_SYNC §8 fixes. A pending
 * answer on a device that cannot reach the server is "Offline", as the row
 * would say, rather than a promise that it is merely about to go.
 */
function queuedLabel(
  status: PendingOpStatus | null,
  reachable: boolean,
): string | null {
  if (status === null) return null;
  if (status === "failed") return SYNC_STATUS_LABELS.failed;
  if (status === "sending") return SYNC_STATUS_LABELS.saving;
  return reachable ? SYNC_STATUS_LABELS.pending : SYNC_STATUS_LABELS.offline;
}

/**
 * A line under a question: why its answer is not simply the server's.
 *
 * Its id is its test id — one check-in sheet is open at a time — so the
 * question can name it in `aria-describedby`, and a screen reader hears
 * "Unchanged" or "Sync failed" with the question rather than as a stray line.
 */
function FieldState({ testId, text }: { testId: string; text: string | null }) {
  if (text === null) return null;
  return (
    <div
      className="text-[length:var(--nx-fs-caption)] text-nx-muted"
      id={testId}
      data-testid={testId}
    >
      {text}
    </div>
  );
}

/** The ids of the lines that are showing, for `aria-describedby`. */
function describedBy(lines: ReadonlyArray<[id: string, text: string | null]>) {
  const ids = lines.filter(([, text]) => text !== null).map(([id]) => id);
  return ids.length > 0 ? ids.join(" ") : undefined;
}

/** The check-in's local calendar date, spelled out for the sheet's subtitle. */
function formatDate(date: string): string {
  return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

type Errors = {
  bodyweight?: string | undefined;
  notes?: string | undefined;
  root?: string | undefined;
};

/**
 * The editor.
 *
 * The draft is seeded from, and kept merged with, the projection during
 * render — the pattern the hook documents. `mergeCheckinDraft` fills only the
 * fields the person has not touched, so an answer that lands late (a slow read,
 * a queue change) fills in around their typing instead of resetting it, and it
 * refuses a projection for another owner or day. Each open mounts a fresh
 * draft: after a save the sheet closes, and the next one starts from the
 * projection, queued answers included, with nothing marked edited.
 *
 * Unknown is a state per field, not per form. A field is `unknown` when neither
 * the server's read nor a queued check-in says what it holds — offline, a read
 * that failed, or a read that predates a queued answer leaving the queue. Such
 * a field says "Unchanged" rather than looking blank, and saving leaves it
 * alone unless the person sets it.
 *
 * The weight is typed in the unit beside the box, so it is held apart from the
 * draft (which is kilograms) until the save converts it once.
 */
export function CheckinForm({
  date,
  unitSystem,
  queued,
  onQueued,
}: {
  date: string;
  unitSystem: "imperial" | "metric";
  /** Whether a check-in for this date has already been queued on this device. */
  queued: boolean;
  /**
   * Called once the write is durable and the engine has re-read the queue —
   * or tried to. `stale` is the engine's state when that re-read failed, and
   * so still describes the queue before this write; null when it succeeded.
   */
  onQueued: (stale: SyncEngineState | null) => void;
}) {
  const { engine, db, state, queueOwnerId } = useSyncEngine();
  const { projection, baseline } = useCheckinProjection(date);
  const queryClient = useQueryClient();

  const owner = queueOwnerId ?? "";
  const [edits, setEdits] = useState<CheckinEdits>(() =>
    emptyCheckinEdits(owner, date),
  );
  // Another account or day is another draft; neither inherits edits.
  const current =
    edits.draft.ownerId === owner && edits.draft.date === date
      ? edits
      : emptyCheckinEdits(owner, date);
  const merged = projection
    ? mergeCheckinDraft(current.draft, projection)
    : current.draft;
  if (merged !== edits.draft) setEdits({ draft: merged, blind: current.blind });
  const shown: CheckinEdits = { draft: merged, blind: current.blind };

  const [unit, setUnit] = useState<EntryUnit>(unitSystem === "metric" ? "kg" : "lb");
  /**
   * What is in the weight box, keyed like the draft: a number typed for one
   * account or day is not an answer for another. `undefined` is untouched.
   */
  const [weightEntry, setWeightEntry] = useState<{
    ownerId: string;
    date: string;
    value: number | null;
  } | null>(null);
  const typedWeight =
    weightEntry !== null && weightEntry.ownerId === owner && weightEntry.date === date
      ? weightEntry.value
      : undefined;
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);

  const bodyweight: TypedBodyweight | null =
    typedWeight === undefined ? null : { value: typedWeight, unit };
  const patch = toCheckinPatch({ draft: merged, projection, bodyweight });

  /**
   * Whether `field` is one saving leaves alone because this device does not
   * know it. Read off the projection rather than the draft: a box typed into
   * and emptied again is `empty` in the draft, but it sends nothing over an
   * answer nobody here has seen, so it is still unchanged.
   */
  const unknown = (field: CheckinField): boolean =>
    (projection?.fields[field].projected.kind ?? "unknown") === "unknown" &&
    (patch === null || !(field in patch));
  const anyUnknown = CHECKIN_FIELDS.some(unknown);

  function stateFor(field: CheckinField): string | null {
    const status = queuedLabel(fieldQueue(projection, field), state.reachable);
    if (status !== null) return status;
    return field !== "notes" && field !== "bodyweightKg" && unknown(field)
      ? CHECKIN_COPY.unchanged
      : null;
  }

  const shownWeight = ((): number | null => {
    if (typedWeight !== undefined) return typedWeight;
    const answer = merged.fields.bodyweightKg;
    return answer.kind === "value" ? fromKilograms(answer.value, unit) : null;
  })();
  const notesAnswer = merged.fields.notes;
  const notesState = stateFor("notes");
  const weightState = stateFor("bodyweightKg");
  const weightKept =
    typedWeight === null && merged.fields.bodyweightKg.kind !== "empty"
      ? CHECKIN_COPY.weightKept
      : null;
  const blocked = projection?.ops.some((op) => op.blockedByFailure) ?? false;

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (saving || patch === null) return;

    // Checked here rather than in a schema because the ceiling depends on the
    // unit the number was typed in.
    if (typedWeight != null && !isBodyweightInRange(typedWeight, unit)) {
      setErrors({ bodyweight: "That weight is out of range." });
      return;
    }
    if (
      typeof patch.notes === "string" &&
      patch.notes.length > MAX_CHECKIN_NOTE_LENGTH
    ) {
      setErrors({
        notes: `Keep the note to ${MAX_CHECKIN_NOTE_LENGTH} characters or fewer.`,
      });
      return;
    }
    if (db === null || queueOwnerId === null) {
      setErrors({ root: "This device cannot store a check-in offline." });
      return;
    }

    setSaving(true);
    setErrors({});
    try {
      await queueCheckin(db, patch);
    } catch {
      setErrors({
        root: "This device could not store the check-in. Nothing was recorded.",
      });
      setSaving(false);
      return;
    }

    // The projection's queue read, re-asked now rather than on the engine's
    // next word, so any editor still showing this day sees the new answer
    // without a frame of the old one.
    void queryClient.invalidateQueries({ queryKey: checkinKeys.queue(queueOwnerId) });

    /**
     * Refresh before revealing the status, not after.
     *
     * The engine derives its state from the queue, and until it re-reads it the
     * queue looks empty — which `deriveSyncStatus` reports as "Saved". Showing
     * that the instant a check-in is written, while it exists nowhere but this
     * phone, is precisely the claim PRODUCT_SPEC §14 forbids.
     */
    let stale: SyncEngineState | null = null;
    try {
      await engine?.refreshState();
    } catch {
      // The check-in is already durable, so it is queued whatever happened
      // here; holding the sheet open would only strand the person in front of
      // a save that has already happened. The engine's state still predates
      // the write, so it goes back with the close, and the row will not read
      // it as "Saved" until the engine's next notification replaces it.
      stale = engine?.getState() ?? null;
    }
    onQueued(stale);

    // Nudge the drain rather than awaiting it: the write is already durable and
    // the row reports whatever happens next on its own.
    void engine?.triggerDrain();
  }

  function retryRead(): void {
    if (queueOwnerId === null) return;
    void queryClient.invalidateQueries({
      queryKey: checkinKeys.detail(queueOwnerId, date),
      exact: true,
    });
  }

  return (
    <form
      noValidate
      className="grid gap-4"
      data-testid="checkin-form"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      <div>
        <h3>How are you today?</h3>
        <p className="text-[length:var(--nx-fs-secondary)] leading-snug text-nx-muted">
          {formatDate(date)} · answer what you like and skip the rest.
        </p>
      </div>

      {anyUnknown && baseline === "loading" ? (
        <p
          className="text-[length:var(--nx-fs-secondary)] text-nx-muted"
          data-testid="checkin-loading"
        >
          {CHECKIN_COPY.loading}
        </p>
      ) : null}
      {anyUnknown && baseline !== "loading" ? (
        <div className="grid justify-items-start gap-1" data-testid="checkin-partial">
          <p className="text-[length:var(--nx-fs-secondary)] leading-snug text-nx-muted">
            {CHECKIN_COPY.unavailable}
          </p>
          <Button
            variant="ghost"
            size="xs"
            icon="reset"
            data-testid="checkin-retry-read"
            onClick={retryRead}
          >
            {CHECKIN_COPY.retry}
          </Button>
        </div>
      ) : null}
      {blocked ? (
        <p className="nx-field-error" data-testid="checkin-blocked">
          {CHECKIN_COPY.blocked}
        </p>
      ) : null}

      {SCALES.map((scale) => {
        const answer = merged.fields[scale.name];
        const stateId = `checkin-${scale.name}-state`;
        const stateText = stateFor(scale.name);
        return (
          <div key={scale.name} className="grid gap-1">
            <FivePointScaleField
              label={scale.label}
              testId={`checkin-${scale.name}`}
              value={answer.kind === "value" ? answer.value : null}
              onChange={(next) =>
                setEdits(
                  editCheckinAnswer(
                    shown,
                    scale.name,
                    next === null ? { kind: "empty" } : { kind: "value", value: next },
                    projection,
                  ),
                )
              }
              lowLabel={scale.lowLabel}
              highLabel={scale.highLabel}
              polarity={scale.polarity}
              describedBy={describedBy([[stateId, stateText]])}
            />
            <FieldState testId={stateId} text={stateText} />
          </div>
        );
      })}

      <div className="grid gap-1">
        <span className="nx-stepper-label" id="checkin-bodyweight-label">
          Bodyweight (optional)
        </span>
        <div className="flex items-center gap-2">
          <NumberField
            aria-labelledby="checkin-bodyweight-label"
            nullable
            value={shownWeight}
            onChange={(next) => {
              setWeightEntry({ ownerId: owner, date, value: next });
              setErrors((previous) => ({ ...previous, bodyweight: undefined }));
            }}
            placeholder={unknown("bodyweightKg") ? CHECKIN_COPY.unchanged : "—"}
            aria-describedby={describedBy([
              ["checkin-bodyweight-state", weightState],
              ["checkin-bodyweight-kept", weightKept],
            ])}
            className="nx-input min-w-0 flex-1 tabular-nums"
            data-testid="checkin-bodyweight"
          />
          <Segmented
            className="w-[112px] flex-none"
            aria-label="Bodyweight unit"
            testId="checkin-bodyweight-unit"
            options={UNIT_OPTIONS}
            value={unit}
            onChange={setUnit}
          />
        </div>
        <FieldState testId="checkin-bodyweight-state" text={weightState} />
        <FieldState testId="checkin-bodyweight-kept" text={weightKept} />
      </div>
      <FieldError message={errors.bodyweight} testId="checkin-bodyweight-error" />

      <label className="grid gap-1">
        <span className="nx-stepper-label">Notes</span>
        <TextField
          type="text"
          maxLength={MAX_CHECKIN_NOTE_LENGTH}
          placeholder={
            unknown("notes") ? CHECKIN_COPY.unchanged : "Anything worth remembering"
          }
          data-testid="checkin-notes"
          aria-describedby={describedBy([["checkin-notes-state", notesState]])}
          value={notesAnswer.kind === "value" ? notesAnswer.value : ""}
          onChange={(event) => {
            const text = event.target.value;
            setEdits(
              editCheckinAnswer(
                shown,
                "notes",
                text === "" ? { kind: "empty" } : { kind: "value", value: text },
                projection,
              ),
            );
          }}
        />
      </label>
      <FieldState testId="checkin-notes-state" text={notesState} />
      <FieldError message={errors.notes} testId="checkin-notes-error" />

      <FieldError message={errors.root} testId="checkin-error" />

      <div className="grid">
        <Button
          type="submit"
          variant="primary"
          className="w-full"
          disabled={patch === null || saving}
          data-testid="save-checkin"
        >
          {queued ? "Update check-in" : "Save check-in"}
        </Button>
      </div>
    </form>
  );
}

/** The queue's status for one field, or null when nothing queued touches it. */
function fieldQueue(
  projection: CheckinProjection | null,
  field: CheckinField,
): PendingOpStatus | null {
  return projection?.fields[field].queued ?? null;
}
