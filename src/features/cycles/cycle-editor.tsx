"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormProvider, useForm, useWatch } from "react-hook-form";

import { DayCard } from "./day-card";
import { FieldError } from "@/features/forms/fields";
import { TRAINING_CYCLE_STATUS_LABELS } from "@/lib/cycles/labels";
import {
  CYCLE_DAY_COUNT,
  cycleEndDate,
  cyclePlanSchema,
  emptyCyclePlan,
  type CyclePlan,
  type CyclePlanExerciseInput,
  type CyclePlanInput,
  type TrainingCycleStatus,
} from "@/lib/cycles/plan-input";
import { fetchJson } from "@/lib/query/fetch-json";
import { cycleKeys } from "@/lib/query/keys";
import type { EditableCycle } from "@/server/repositories/cycle-editor";

/**
 * The manual cycle builder (PRODUCT_SPEC §13, phase step 4).
 *
 * One `useForm` over the whole fourteen-day tree, because the schema's rules
 * are cross-day — exactly fourteen distinct offsets — and cannot be checked a
 * day at a time. `FormProvider` is what keeps that from turning into twenty
 * props threaded through every card.
 *
 * Validation runs through `cyclePlanSchema`, the same module the Route Handler
 * re-validates with (FRONTEND_DATA_ARCHITECTURE.md §6).
 */

const INPUT_CLASS =
  "rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-2";

/** Today in the user's own zone — a UTC read is yesterday for half the evening. */
function todayLocalDate(): string {
  const now = new Date();
  const offsetMs = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offsetMs).toISOString().slice(0, 10);
}

function toFormValues(cycle: EditableCycle): CyclePlanInput {
  return {
    startsOn: cycle.startsOn,
    goal: cycle.goal,
    days: cycle.days.map((day) => ({
      dayOffset: day.dayOffset,
      name: day.name,
      isRest: day.isRest,
      estimatedMinutes: day.estimatedMinutes,
      ...(day.notes === null ? {} : { notes: day.notes }),
      groups: day.groups.map((group) => ({
        id: group.id,
        kind: group.kind,
        label: group.label,
        rounds: group.rounds,
        restSecondsAfter: group.restSecondsAfter,
      })),
      exercises: day.exercises.map((exercise) => ({
        id: exercise.id,
        exerciseId: exercise.exerciseId,
        groupId: exercise.groupId,
        sets: exercise.sets,
        repMin: exercise.repMin,
        repMax: exercise.repMax,
        targetLoadKg: exercise.targetLoadKg,
        targetAssistedLoadKg: exercise.targetAssistedLoadKg,
        targetRir: exercise.targetRir,
        targetRpe: exercise.targetRpe,
        targetDurationSeconds: exercise.targetDurationSeconds,
        targetDistanceM: exercise.targetDistanceM,
        restSeconds: exercise.restSeconds,
        // The repository types these as plain strings because they come back
        // from Drizzle as the column type; the enum tuples they belong to are
        // pinned against the Postgres enums by unit test.
        progressionStrategy:
          exercise.progressionStrategy as CyclePlanExerciseInput["progressionStrategy"],
        sourceType: exercise.sourceType as CyclePlanExerciseInput["sourceType"],
        ...(exercise.note === null ? {} : { note: exercise.note }),
      })),
    })),
  };
}

export function CycleEditor({ cycle }: { cycle?: EditableCycle }) {
  const router = useRouter();
  const queryClient = useQueryClient();

  /**
   * Names for the exercises already on the plan, so a saved cycle reads as
   * exercise names rather than uuids. Seeded from the server's join and added
   * to as the picker resolves new ones — the plan itself carries only ids,
   * which is what the tables store.
   */
  const [exerciseNames, setExerciseNames] = useState<Map<string, string>>(
    () =>
      new Map(
        (cycle?.days ?? []).flatMap((day) =>
          day.exercises.map(
            (exercise) => [exercise.exerciseId, exercise.exerciseName] as const,
          ),
        ),
      ),
  );

  const form = useForm<CyclePlanInput, unknown, CyclePlan>({
    resolver: zodResolver(cyclePlanSchema),
    defaultValues:
      cycle === undefined
        ? (emptyCyclePlan(todayLocalDate()) as CyclePlanInput)
        : toFormValues(cycle),
  });

  const startsOn = useWatch({ control: form.control, name: "startsOn" });

  const isDraft = cycle === undefined || cycle.status === "draft";

  const save = useMutation({
    mutationFn: (plan: CyclePlan) =>
      cycle === undefined
        ? fetchJson<{ cycleId: string }>("/api/cycles", {
            method: "POST",
            body: JSON.stringify(plan),
          })
        : fetchJson<{ cycleId: string }>(`/api/cycles/${cycle.id}`, {
            method: "PUT",
            body: JSON.stringify(plan),
          }),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      router.push(`/plan/${saved.cycleId}`);
      router.refresh();
    },
  });

  /**
   * Activation is NOT optimistic (FRONTEND_DATA_ARCHITECTURE.md §4). It is
   * transactional and one-shot, and a false "active" that rolled back would
   * have the user believe a cycle is live when it is not — the same reasoning
   * that keeps finish-workout and plan approval off the optimistic path.
   */
  const activate = useMutation({
    mutationFn: () =>
      fetchJson<{ activatedAt: string }>(`/api/cycles/${cycle?.id}/activate`, {
        method: "POST",
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      router.push("/today");
      router.refresh();
    },
  });

  const discard = useMutation({
    mutationFn: () =>
      fetchJson<{ cycleId: string }>(`/api/cycles/${cycle?.id}`, { method: "DELETE" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      router.push("/plan");
      router.refresh();
    },
  });

  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col gap-6 px-6 py-8">
      <header className="flex flex-col gap-2">
        <Link href="/plan" className="text-sm text-[var(--color-ink-muted)] underline">
          ← Plans
        </Link>
        <h1 className="text-2xl font-semibold">
          {cycle === undefined ? "New cycle" : "Edit cycle"}
        </h1>
        {!isDraft && cycle !== undefined ? (
          <p
            className="rounded-lg border border-[var(--color-border-subtle)] px-3 py-2 text-sm text-[var(--color-ink-muted)]"
            data-testid="cycle-locked-notice"
          >
            This cycle is {TRAINING_CYCLE_STATUS_LABELS[cycle.status]}. Sessions are
            logged against its exercises, so it can no longer be edited.
          </p>
        ) : null}
      </header>

      <FormProvider {...form}>
        <form
          className="flex flex-col gap-5"
          noValidate
          data-testid="cycle-form"
          onSubmit={(event) => {
            // The `.catch` discards the rejection at this call site only; the
            // mutation's own isError/error still drive the message below.
            void form.handleSubmit((values) =>
              save.mutateAsync(values).catch(() => undefined),
            )(event);
          }}
        >
          <fieldset disabled={!isDraft} className="flex flex-col gap-5">
            <label className="flex flex-col gap-2">
              <span className="text-sm">Starts on</span>
              <input
                type="date"
                data-testid="starts-on-input"
                className={INPUT_CLASS}
                {...form.register("startsOn")}
              />
              <span className="text-sm text-[var(--color-ink-muted)]">
                Fourteen days, ending {startsOn ? cycleEndDate(startsOn) : "—"}.
              </span>
              <FieldError
                message={form.formState.errors.startsOn?.message}
                testId="starts-on-error"
              />
            </label>

            <label className="flex flex-col gap-2">
              <span className="text-sm">Goal for this cycle (optional)</span>
              <input
                type="text"
                data-testid="cycle-goal-input"
                className={INPUT_CLASS}
                {...form.register("goal")}
              />
            </label>

            <div className="flex flex-col gap-3">
              {Array.from({ length: CYCLE_DAY_COUNT }, (_, dayIndex) => (
                <DayCard
                  key={dayIndex}
                  dayIndex={dayIndex}
                  startsOn={startsOn ?? ""}
                  exerciseNames={exerciseNames}
                  onNameExercise={(exerciseId, name) =>
                    setExerciseNames((current) =>
                      new Map(current).set(exerciseId, name),
                    )
                  }
                />
              ))}
            </div>
          </fieldset>

          <FieldError
            message={form.formState.errors.days?.message}
            testId="days-error"
          />

          {save.isError ? (
            <p className="text-sm text-[var(--color-danger)]" data-testid="save-error">
              {save.error.message}
            </p>
          ) : null}

          {isDraft ? (
            <button
              type="submit"
              disabled={save.isPending}
              data-testid="save-cycle"
              className="rounded-lg bg-[var(--color-accent)] px-4 py-3 font-medium text-[var(--color-accent-ink)] disabled:opacity-40"
            >
              {save.isPending ? "Saving…" : "Save cycle"}
            </button>
          ) : null}
        </form>
      </FormProvider>

      {cycle !== undefined && cycle.status === "draft" ? (
        <section className="flex flex-col gap-3 border-t border-[var(--color-border-subtle)] pt-6">
          {activate.isError ? (
            <p
              className="text-sm text-[var(--color-danger)]"
              data-testid="activate-error"
            >
              {activate.error.message}
            </p>
          ) : null}

          <button
            type="button"
            disabled={activate.isPending}
            onClick={() => void activate.mutateAsync().catch(() => undefined)}
            data-testid="activate-cycle"
            className="rounded-lg border border-[var(--color-accent)] px-4 py-3 font-medium disabled:opacity-40"
          >
            {activate.isPending ? "Starting…" : "Start this cycle"}
          </button>

          <button
            type="button"
            disabled={discard.isPending}
            onClick={() => void discard.mutateAsync().catch(() => undefined)}
            data-testid="delete-cycle"
            className="self-start text-sm text-[var(--color-ink-muted)] underline"
          >
            Discard this draft
          </button>
        </section>
      ) : null}
    </main>
  );
}

export type { TrainingCycleStatus };
