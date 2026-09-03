"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useController, useForm, type Control } from "react-hook-form";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { FieldError } from "@/features/forms/fields";
import { FivePointScaleField, SCALE_COPY } from "@/features/forms/five-point-scale";
import { nullableNumber } from "@/lib/forms/numbers";
import { CHECKIN_QUEUE_GROUP, enqueueOperation } from "@/lib/offline/queue";
import { SYNC_STATUS_LABELS } from "@/lib/offline/sync-status";
import { newOperationId } from "@/lib/offline/uuid";
import {
  checkinFormSchema,
  isBodyweightInRange,
  MAX_CHECKIN_NOTE_LENGTH,
  toCheckinPayload,
  type CheckinForm,
  type CheckinFormInput,
} from "@/lib/workouts/checkin-form";

/**
 * The daily check-in (phase step 4, PRODUCT_SPEC §14).
 *
 * The first surface that writes through the offline queue rather than posting
 * directly: OFFLINE_SYNC.md §4 requires every mutation to reach Dexie BEFORE the
 * network, so a check-in typed in a gym basement is durable the moment it is
 * submitted and the drain delivers it whenever there is a connection.
 *
 * That is also why there is no mutation and no success toast tied to a response.
 * The honest report is the queue's own status — claiming "Saved" for something
 * that only exists on the phone is exactly what PRODUCT_SPEC §14 forbids.
 */

const INPUT_CLASS =
  "rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-2";

const SCALES = [
  { name: "energy", ...SCALE_COPY.energy },
  { name: "soreness", ...SCALE_COPY.soreness },
  { name: "sleepQuality", ...SCALE_COPY.sleepQuality },
] as const;

/**
 * One scale bound to its field. A controller rather than `register`: the
 * control reports a number or null directly, so there is no input string to
 * parse and an unanswered question stays null all the way to the payload.
 */
function ScaleQuestion({
  control,
  scale,
}: {
  control: Control<CheckinFormInput, unknown, CheckinForm>;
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

export function CheckinForm({
  date,
  unitSystem,
}: {
  /** The user's local calendar date — one check-in per day. */
  date: string;
  unitSystem: "imperial" | "metric";
}) {
  const { engine, db, state } = useSyncEngine();
  const [queued, setQueued] = useState(false);

  const form = useForm<CheckinFormInput, unknown, CheckinForm>({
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

  async function submit(values: CheckinForm): Promise<void> {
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
      await enqueueOperation(db, {
        operation: {
          operationId: newOperationId(),
          kind: "checkin",
          // Client-minted: a check-in written in airplane mode already refers to
          // an id no server has seen, and the applier upserts on (user, date).
          entityId: newOperationId(),
          payload: toCheckinPayload(values, date),
        },
        // The group key is never the entity id — a check-in belongs to no
        // session, and IndexedDB does not index an absent key, so a row keyed
        // that way would be invisible to the drain and never send.
        queueGroup: CHECKIN_QUEUE_GROUP,
      });
    } catch {
      form.setError("root", {
        message: "This device could not store the check-in. Nothing was recorded.",
      });
      return;
    }

    /**
     * Refresh before revealing the status line, not after.
     *
     * The engine derives its state from the queue, and until it re-reads it the
     * queue looks empty — which `deriveSyncStatus` reports as "Saved". Showing
     * that the instant a check-in is written, while it exists nowhere but this
     * phone, is precisely the claim PRODUCT_SPEC §14 forbids.
     */
    await engine?.refreshState();
    setQueued(true);

    // Nudge the drain rather than awaiting it: the write is already durable and
    // the status line reports whatever happens next on its own.
    void engine?.triggerDrain();
  }

  return (
    <section
      className="flex flex-col gap-4 rounded-xl border border-[var(--color-border-subtle)] px-4 py-5"
      data-testid="checkin"
    >
      <header className="flex items-baseline justify-between gap-2">
        <h2 className="text-lg font-medium">How are you today?</h2>
        <span
          className="text-sm text-[var(--color-ink-muted)]"
          data-testid="checkin-sync-status"
        >
          {queued ? SYNC_STATUS_LABELS[state.status] : ""}
        </span>
      </header>

      <form
        className="flex flex-col gap-4"
        noValidate
        data-testid="checkin-form"
        onSubmit={(event) => {
          void form.handleSubmit(submit)(event);
        }}
      >
        {SCALES.map((scale) => (
          <ScaleQuestion key={scale.name} control={form.control} scale={scale} />
        ))}

        <div className="flex items-end gap-2">
          <label className="flex flex-1 flex-col gap-2">
            <span className="text-sm">Bodyweight (optional)</span>
            <input
              type="number"
              inputMode="decimal"
              step="0.1"
              min={0}
              data-testid="checkin-bodyweight"
              className={INPUT_CLASS}
              {...form.register("bodyweight", { setValueAs: nullableNumber })}
            />
          </label>
          <select
            data-testid="checkin-bodyweight-unit"
            className={INPUT_CLASS}
            {...form.register("bodyweightUnit")}
          >
            <option value="kg">kg</option>
            <option value="lb">lb</option>
          </select>
        </div>
        <FieldError
          message={form.formState.errors.bodyweight?.message}
          testId="checkin-bodyweight-error"
        />

        <label className="flex flex-col gap-2">
          <span className="text-sm">Notes</span>
          <input
            type="text"
            maxLength={MAX_CHECKIN_NOTE_LENGTH}
            data-testid="checkin-notes"
            className={INPUT_CLASS}
            {...form.register("notes")}
          />
        </label>

        <FieldError
          message={form.formState.errors.root?.message}
          testId="checkin-error"
        />

        <button
          type="submit"
          data-testid="save-checkin"
          className="rounded-lg bg-[var(--color-accent)] px-4 py-3 font-medium text-[var(--color-accent-ink)]"
        >
          {queued ? "Update check-in" : "Save check-in"}
        </button>
      </form>
    </section>
  );
}
