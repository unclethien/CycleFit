"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useController, useForm, type Control } from "react-hook-form";

import {
  Button,
  FieldError,
  NumberField,
  Row,
  Section,
  Segmented,
  TextField,
  type SegmentedOption,
} from "@/components/controls";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { queueCheckin } from "@/features/today/checkin-operation";
import { useCheckinDay } from "@/features/today/checkin-local-state";
import { CheckinPrompt } from "@/features/today/checkin-prompt";
import { FivePointScaleField, SCALE_COPY } from "@/features/forms/five-point-scale";
import { openSheet } from "@/features/ui/sheet-store";
import type { OfflineDb } from "@/lib/offline/db";
import type { SyncEngine } from "@/lib/offline/sync-engine";
import { SYNC_STATUS_LABELS } from "@/lib/offline/sync-status";
import {
  checkinFormSchema,
  isBodyweightInRange,
  MAX_CHECKIN_NOTE_LENGTH,
  toCheckinPayload,
  type CheckinForm as CheckinValues,
  type CheckinFormInput,
} from "@/lib/workouts/checkin-form";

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
 * The sheet host renders in the signed-in layout, not in this screen's tree, so
 * the form takes the engine and the queue as props from the row that opened it
 * instead of reading them from context.
 */

const SCALES = [
  { name: "energy", ...SCALE_COPY.energy },
  { name: "soreness", ...SCALE_COPY.soreness },
  { name: "sleepQuality", ...SCALE_COPY.sleepQuality },
] as const;

const UNIT_OPTIONS: readonly SegmentedOption<"kg" | "lb">[] = [
  { value: "kg", label: "kg" },
  { value: "lb", label: "lb" },
];

type CheckinControl = Control<CheckinFormInput, unknown, CheckinValues>;

export function CheckinSection({
  date,
  unitSystem,
}: {
  /** The user's local calendar date — one check-in per day. */
  date: string;
  unitSystem: "imperial" | "metric";
}) {
  const { engine, db, state, queueOwnerId } = useSyncEngine();
  const { done, skipped, markDone, skipToday } = useCheckinDay(queueOwnerId, date);

  function open(): void {
    openSheet((close) => (
      <CheckinForm
        date={date}
        unitSystem={unitSystem}
        engine={engine}
        db={db}
        queued={done}
        onQueued={() => {
          markDone();
          close();
        }}
      />
    ));
  }

  /**
   * Unanswered and undismissed, the check-in is a recommendation rather than a
   * row to notice. Once either is true it goes back to being the row, so the
   * answers can still be updated and the queue's own status is still on screen.
   */
  if (!done && !skipped) {
    return <CheckinPrompt onOpen={open} onSkip={skipToday} />;
  }

  return (
    <Section title="Check-in" testId="checkin-section">
      <Row
        icon="heart"
        iconTint="var(--pink)"
        title="How are you today?"
        subtitle={
          done ? "Tap to update your answers" : "Energy, soreness, sleep, bodyweight"
        }
        value={
          <span data-testid="checkin-sync-status">
            {done ? SYNC_STATUS_LABELS[state.status] : ""}
          </span>
        }
        accessory="chevron"
        onClick={open}
        testId="checkin"
      />
    </Section>
  );
}

/**
 * One scale bound to its field. A controller rather than `register`: the
 * control reports a number or null directly, so there is no input string to
 * parse and an unanswered question stays null all the way to the payload.
 */
function ScaleQuestion({
  control,
  scale,
}: {
  control: CheckinControl;
  scale: (typeof SCALES)[number];
}) {
  const { field } = useController({ control, name: scale.name });

  return (
    <FivePointScaleField
      label={scale.label}
      testId={`checkin-${scale.name}`}
      value={field.value ?? null}
      onChange={field.onChange}
      lowLabel={scale.lowLabel}
      highLabel={scale.highLabel}
      polarity={scale.polarity}
    />
  );
}

function BodyweightQuestion({ control }: { control: CheckinControl }) {
  const weight = useController({ control, name: "bodyweight" });
  const unit = useController({ control, name: "bodyweightUnit" });

  return (
    <div className="q">
      <span className="lbl" id="checkin-bodyweight-label">
        Bodyweight (optional)
      </span>
      <div className="row" style={{ gap: 8 }}>
        <NumberField
          className="field"
          aria-labelledby="checkin-bodyweight-label"
          nullable
          value={weight.field.value ?? null}
          onChange={weight.field.onChange}
          placeholder="—"
          style={{ flex: 1 }}
          data-testid="checkin-bodyweight"
        />
        <Segmented
          className="seg-inline"
          aria-label="Bodyweight unit"
          testId="checkin-bodyweight-unit"
          options={UNIT_OPTIONS}
          value={unit.field.value ?? "kg"}
          onChange={unit.field.onChange}
        />
      </div>
    </div>
  );
}

/** The check-in's local calendar date, spelled out for the sheet's subtitle. */
function formatDate(date: string): string {
  return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

export function CheckinForm({
  date,
  unitSystem,
  engine,
  db,
  queued,
  onQueued,
}: {
  date: string;
  unitSystem: "imperial" | "metric";
  engine: SyncEngine | null;
  db: OfflineDb | null;
  /** Whether a check-in for this date has already been queued on this device. */
  queued: boolean;
  /** Called once the write is durable and the engine has re-read the queue. */
  onQueued: () => void;
}) {
  const form = useForm<CheckinFormInput, unknown, CheckinValues>({
    resolver: zodResolver(checkinFormSchema),
    defaultValues: {
      energy: null,
      soreness: null,
      sleepQuality: null,
      bodyweight: null,
      bodyweightUnit: unitSystem === "metric" ? "kg" : "lb",
      notes: "",
    },
  });

  async function submit(values: CheckinValues): Promise<void> {
    // Checked here rather than in the schema because the ceiling depends on the
    // unit, and the schema validates one field at a time.
    if (
      values.bodyweight !== null &&
      !isBodyweightInRange(values.bodyweight, values.bodyweightUnit)
    ) {
      form.setError("bodyweight", { message: "That weight is out of range." });
      return;
    }

    if (db === null) {
      form.setError("root", {
        message: "This device cannot store a check-in offline.",
      });
      return;
    }

    try {
      await queueCheckin(db, toCheckinPayload(values, date));
    } catch {
      form.setError("root", {
        message: "This device could not store the check-in. Nothing was recorded.",
      });
      return;
    }

    /**
     * Refresh before revealing the status, not after.
     *
     * The engine derives its state from the queue, and until it re-reads it the
     * queue looks empty — which `deriveSyncStatus` reports as "Saved". Showing
     * that the instant a check-in is written, while it exists nowhere but this
     * phone, is precisely the claim PRODUCT_SPEC §14 forbids.
     */
    await engine?.refreshState();
    onQueued();

    // Nudge the drain rather than awaiting it: the write is already durable and
    // the row reports whatever happens next on its own.
    void engine?.triggerDrain();
  }

  return (
    <form
      noValidate
      data-testid="checkin-form"
      onSubmit={(event) => {
        void form.handleSubmit(submit)(event);
      }}
    >
      <h3>How are you today?</h3>
      <div className="muted small" style={{ marginBottom: 16 }}>
        {formatDate(date)} · answer what you like and skip the rest.
      </div>

      {SCALES.map((scale) => (
        <ScaleQuestion key={scale.name} control={form.control} scale={scale} />
      ))}

      <BodyweightQuestion control={form.control} />
      <FieldError
        message={form.formState.errors.bodyweight?.message}
        testId="checkin-bodyweight-error"
      />

      <label className="q" style={{ display: "block" }}>
        <span className="lbl">Notes</span>
        <TextField
          type="text"
          maxLength={MAX_CHECKIN_NOTE_LENGTH}
          placeholder="Anything worth remembering"
          data-testid="checkin-notes"
          {...form.register("notes")}
        />
      </label>

      <FieldError
        message={form.formState.errors.root?.message}
        testId="checkin-error"
      />

      <div className="actions">
        <Button type="submit" variant="primary" data-testid="save-checkin">
          {queued ? "Update check-in" : "Save check-in"}
        </Button>
      </div>
    </form>
  );
}
