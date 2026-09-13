/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/RoutineEdit.jsx, the header, list and delete confirm),
 * licensed AGPL-3.0-or-later; see NOTICE.md. Adapted: a fourteen-day cycle
 * held in one react-hook-form tree and saved through CycleFit's cycle Route
 * Handlers, with activation and a locked state for cycles already in use.
 */
"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import { z } from "zod";

import { Icon } from "@/components/icon";
import { Button, FieldError, TextField } from "@/components/controls";
import { openSheet } from "@/features/ui/sheet-store";
import { formatDateRange } from "@/lib/cycles/describe";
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
import { todayLocalDate } from "@/lib/dates/local-date";
import { useGenerateFirstCycle } from "@/lib/cycles/generate";
import { fetchJson } from "@/lib/query/fetch-json";
import { cycleKeys } from "@/lib/query/keys";
import { postDeterministicPlan } from "@/lib/reviews/review-client";
import { entryUnitFor, type UnitSystem } from "@/lib/workouts/load-units";
import type { EditableCycle } from "@/server/repositories/cycle-editor";
import type { PlanDraftDigest } from "@/server/repositories/plan-drafts";

import { DayCard } from "./day-card";
import { GeneratedDraftBanner } from "./generated-draft-banner";
import { PlanDiffPanel } from "./plan-diff-panel";

/**
 * The manual cycle builder (PRODUCT_SPEC §13).
 *
 * One `useForm` over the whole fourteen-day tree, because the schema's rules
 * are cross-day — exactly fourteen distinct offsets — and cannot be checked a
 * day at a time. `FormProvider` is what keeps that from turning into twenty
 * props threaded through every card.
 *
 * Validation runs through `cyclePlanSchema`, the same module the Route Handler
 * re-validates with (FRONTEND_DATA_ARCHITECTURE.md §6).
 */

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
        plannedSets: exercise.plannedSets,
        repMin: exercise.repMin,
        repMax: exercise.repMax,
        targetLoadKg: exercise.targetLoadKg,
        trainingMaxKg: exercise.trainingMaxKg,
        percentOfMax: exercise.percentOfMax,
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

/**
 * Why the engine's plan is on screen after a model was asked, if it was.
 *
 * Read off the draft digest rather than taken as a prop: the reason is decided
 * when the draft is written, and by the time the plan screen renders it the
 * request that planned it is long over. Parsed rather than dereferenced
 * because the digest comes from a jsonb payload some other build may have
 * written, where the field is simply absent.
 */
const fallbackReasonSchema = z.object({ fallbackReason: z.string().nullish() });

function fallbackReasonOf(draft: PlanDraftDigest | null): string | null {
  const parsed = fallbackReasonSchema.safeParse(draft);
  return parsed.success ? (parsed.data.fallbackReason ?? null) : null;
}

/**
 * The plan as the server would store it, rendered so two of them can be
 * compared.
 *
 * Compared after normalization rather than field by field, because the form
 * holds strings where the payload holds numbers: `"5"` and `5` are the same
 * saved plan and must not read as an unsaved edit. A draft that does not
 * currently validate has no fingerprint at all, which is the right answer — it
 * is certainly not what was last saved.
 */
function planFingerprint(values: unknown): string | null {
  const parsed = cyclePlanSchema.safeParse(values);
  return parsed.success ? JSON.stringify(parsed.data) : null;
}

/**
 * The discard confirm keeps its own error line: the sheet renders outside the
 * editor's tree, so the mutation's `isError` cannot reach it as a prop.
 */
function DiscardConfirm({
  onConfirm,
  close,
  reviewDraft = false,
}: {
  onConfirm: () => Promise<unknown>;
  close: () => void;
  /** A draft proposed from a cycle review: rejecting it is a decision. */
  reviewDraft?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <div data-testid="delete-cycle-confirm">
      <h3>{reviewDraft ? "Reject this plan?" : "Discard this draft?"}</h3>
      <p className="small dim sheet-sub">
        The cycle and every day on it are removed. Nothing has been logged against a
        draft, so there is nothing else to lose.
        {reviewDraft
          ? " The cycle you finished stays measured, and you can plan the next one again from its review."
          : ""}
      </p>
      {error === null ? null : (
        <p className="small err" role="alert" data-testid="delete-error">
          {error}
        </p>
      )}
      <Button
        variant="danger"
        icon="trash"
        disabled={busy}
        data-testid="delete-cycle-confirmed"
        onClick={() => {
          setBusy(true);
          setError(null);
          onConfirm()
            .then(() => close())
            .catch((cause: unknown) => {
              setError(cause instanceof Error ? cause.message : "Could not discard.");
              setBusy(false);
            });
        }}
      >
        {busy ? "Discarding…" : "Discard"}
      </Button>
      <div style={{ height: 8 }} />
      <Button variant="ghost" onClick={close} data-testid="delete-cycle-cancel">
        Keep it
      </Button>
    </div>
  );
}

export function CycleEditor({
  cycle,
  aiEnabled = false,
  unitSystem = "imperial",
  resetControl = null,
  coachEntry = null,
}: {
  cycle?: EditableCycle;
  /** Whether asking a model again is on the table; see the banner. */
  aiEnabled?: boolean;
  /**
   * The unit the change panel reads stored kilograms in. Imperial by default,
   * which is the profile column's own default.
   */
  unitSystem?: UnitSystem;
  /**
   * The reset control for an active cycle, mounted by the page because it needs
   * the offline queue's provider and the editor itself does not.
   */
  resetControl?: ReactNode;
  /** The coach entry point, when this deployment has a coach to enter. */
  coachEntry?: ReactNode;
}) {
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

  const [lateralities, setLateralities] = useState(
    () =>
      new Map(
        (cycle?.days ?? []).flatMap((day) =>
          day.exercises.map(
            (exercise) => [exercise.exerciseId, exercise.laterality ?? null] as const,
          ),
        ),
      ),
  );

  /**
   * What each exercise is logged as, kept beside the names for the same
   * reason: the plan stores ids, and the settings sheet needs the catalog's
   * modality to decide which progression rules the exercise can carry.
   */
  const [modalities, setModalities] = useState(
    () =>
      new Map(
        (cycle?.days ?? []).flatMap((day) =>
          day.exercises.map(
            (exercise) => [exercise.exerciseId, exercise.modality ?? null] as const,
          ),
        ),
      ),
  );

  const startsOn = useWatch({ control: form.control, name: "startsOn" });

  const isDraft = cycle === undefined || cycle.status === "draft";

  /**
   * The cycle this editor is saving into, which a first save can create.
   *
   * Held in state rather than read off the prop because a save no longer always
   * navigates: when newer edits are on screen the editor stays where it is, and
   * the next save has to edit the cycle the last one created instead of making
   * a second one.
   */
  const [cycleId, setCycleId] = useState<string | null>(cycle?.id ?? null);

  const save = useMutation({
    mutationFn: (plan: CyclePlan) =>
      cycleId === null
        ? fetchJson<{ cycleId: string }>("/api/cycles", {
            method: "POST",
            body: JSON.stringify(plan),
          })
        : fetchJson<{ cycleId: string }>(`/api/cycles/${cycleId}`, {
            method: "PUT",
            body: JSON.stringify(plan),
          }),
    onSuccess: (saved, submitted) => {
      setCycleId(saved.cycleId);
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });

      /**
       * A save is a baseline for the values it SENT, and for nothing else.
       *
       * Typing continues while the request is in flight, and those edits are
       * newer than the server's copy. Marking the form clean would then let
       * "Start this cycle" activate a plan the user has already changed —
       * silently, since the screen still shows the newer one — and navigating
       * or resetting would discard the edits outright. So when the values have
       * moved on, this does neither: the edits stay, the form stays dirty, and
       * activation stays closed until they are saved too.
       */
      if (planFingerprint(form.getValues()) !== planFingerprint(submitted)) return;

      // Re-baselined on the values themselves rather than on the submitted
      // payload: they are equal here, and the form's own shape is what its
      // dirty comparison is made against.
      form.reset(form.getValues());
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

  /**
   * Asking for a different plan throws the current draft away server-side and
   * lands on the replacement, so the navigation is part of the mutation rather
   * than something the banner does afterwards.
   */
  const regenerate = useGenerateFirstCycle();

  /**
   * Taking the engine's plan instead of the model's.
   *
   * Offered only on a model-written draft that followed a review: the request
   * replaces that draft with the deterministic one built from the same allowed
   * actions, which is the same thing the review's own button would have made.
   * The reply names the cycle to open, because replacing a draft creates a new
   * one rather than editing this one.
   */
  const useDeterministic = useMutation({
    mutationFn: (previous: string) =>
      postDeterministicPlan(previous, { replaceDraft: true }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      router.push(`/plan/${result.cycleId}`);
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

  const endsOn = startsOn ? cycleEndDate(startsOn) : null;

  /**
   * Whether the screen is showing something the server has not been told about.
   *
   * The whole reason activation is gated. Activation reads the persisted cycle,
   * so starting one while edits are on screen would begin a fortnight of the
   * plan the user can see they have changed — and the two mutations touch the
   * same row, so letting them overlap would race besides.
   */
  const unsaved = isDraft && form.formState.isDirty;
  const activationBlocked = unsaved || save.isPending || activate.isPending;

  /**
   * The cycle this draft was planned to follow, and how it differs from it.
   *
   * Both are read defensively: a draft written by an older build carries
   * neither, and a plan screen that threw on one would take the editor down
   * with it.
   */
  const previousCycleId = cycle?.previousCycleId ?? null;
  const diff = cycle?.diff ?? null;
  /** A draft the user is being asked to accept in place of the last fortnight. */
  const reviewDraft = isDraft && previousCycleId !== null;

  return (
    <main className="page">
      <div className="hdr back">
        <Link href="/plan" className="iconbtn" aria-label="Back to plan">
          <Icon name="chevronLeft" />
        </Link>
        <div className="grow">
          <h1>{cycle === undefined ? "New cycle" : "Cycle"}</h1>
          <div className="sub">
            {startsOn && endsOn ? formatDateRange(startsOn, endsOn) : "Fourteen days"}
          </div>
        </div>
      </div>

      {cycle === undefined ? null : (
        <GeneratedDraftBanner
          source={cycle.source}
          draft={cycle.draft}
          aiEnabled={aiEnabled}
          regenerating={regenerate.isPending}
          error={regenerate.isError ? regenerate.error.message : null}
          showWarnings={previousCycleId === null || diff === null}
          onRegenerate={() => {
            regenerate
              // A draft that follows a cycle is planned again from that
              // cycle's review, which is where its allowed actions live.
              .mutateAsync({ regenerate: true, previousCycleId })
              .then((generated) => {
                router.push(`/plan/${generated.cycleId}`);
                router.refresh();
              })
              .catch(() => undefined);
          }}
        />
      )}

      {!reviewDraft || diff === null ? null : (
        <PlanDiffPanel
          diff={diff}
          unit={entryUnitFor(unitSystem)}
          warnings={cycle?.draft?.warnings ?? []}
          source={cycle?.source ?? "manual"}
          fallbackReason={fallbackReasonOf(cycle?.draft ?? null)}
        />
      )}

      {!isDraft && cycle !== undefined ? (
        <section className="card" data-testid="cycle-locked-notice">
          <p className="small dim">
            This cycle is {TRAINING_CYCLE_STATUS_LABELS[cycle.status]}. Sessions are
            logged against its exercises, so it can no longer be edited.
          </p>
        </section>
      ) : null}

      {cycle !== undefined ? coachEntry : null}

      {cycle?.status === "active" ? resetControl : null}

      <FormProvider {...form}>
        <form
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
          <fieldset disabled={!isDraft} className="cyclefields">
            <section className="card">
              <div className="q">
                <label className="lbl" htmlFor="starts-on-input">
                  Starts on
                </label>
                <TextField
                  id="starts-on-input"
                  type="date"
                  data-testid="starts-on-input"
                  {...form.register("startsOn")}
                />
                <FieldError
                  message={form.formState.errors.startsOn?.message}
                  testId="starts-on-error"
                />
              </div>
              <div className="q">
                <label className="lbl" htmlFor="cycle-goal-input">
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
              <p className="small dim">Fourteen days from the start date.</p>
            </section>

            <h4 className="sec">Days</h4>
            {Array.from({ length: CYCLE_DAY_COUNT }, (_, dayIndex) => (
              <DayCard
                key={dayIndex}
                dayIndex={dayIndex}
                startsOn={startsOn ?? ""}
                exerciseNames={exerciseNames}
                lateralities={lateralities}
                modalities={modalities}
                onNameExercise={(exercise) => {
                  setExerciseNames((current) =>
                    new Map(current).set(exercise.id, exercise.name),
                  );
                  setLateralities((current) =>
                    new Map(current).set(exercise.id, exercise.laterality ?? null),
                  );
                  setModalities((current) =>
                    new Map(current).set(exercise.id, exercise.modality ?? null),
                  );
                }}
              />
            ))}
          </fieldset>

          <FieldError
            message={form.formState.errors.days?.message}
            testId="days-error"
          />

          {save.isError ? (
            <p className="small err" role="alert" data-testid="save-error">
              {save.error.message}
            </p>
          ) : null}

          {isDraft ? (
            <Button
              type="submit"
              variant="primary"
              icon="check"
              disabled={save.isPending || activate.isPending}
              data-testid="save-cycle"
            >
              {save.isPending ? "Saving…" : "Save cycle"}
            </Button>
          ) : null}
        </form>
      </FormProvider>

      {cycle !== undefined && cycle.status === "draft" ? (
        <section className="cycleactions">
          {activate.isError ? (
            <p className="small err" role="alert" data-testid="activate-error">
              {activate.error.message}
            </p>
          ) : null}

          {/*
            Said beside the button rather than behind a tooltip or a toast the
            tap would have to produce: the reason a disabled control is disabled
            belongs where the control is, and this one is an instruction.
          */}
          {activationBlocked && !activate.isPending ? (
            <p className="small dim" data-testid="activate-needs-save">
              {save.isPending
                ? "Saving your changes. Starting will be available once they are stored."
                : "Save your changes first. Starting now would use the last plan you saved, not the one on screen."}
            </p>
          ) : null}

          <Button
            variant="tinted"
            icon="play"
            disabled={activationBlocked}
            onClick={() => void activate.mutateAsync().catch(() => undefined)}
            data-testid="activate-cycle"
          >
            {activate.isPending ? "Starting…" : "Start this cycle"}
          </Button>

          {/* Only a model's plan has a deterministic alternative to fall back
              to: the engine's own draft already is one. */}
          {reviewDraft && cycle.source === "ai" && previousCycleId !== null ? (
            <>
              {useDeterministic.isError ? (
                <p
                  className="small err"
                  role="alert"
                  data-testid="use-deterministic-instead-error"
                >
                  {useDeterministic.error.message}
                </p>
              ) : null}
              <Button
                variant="tinted"
                icon="clipboard"
                disabled={useDeterministic.isPending}
                onClick={() =>
                  void useDeterministic
                    .mutateAsync(previousCycleId)
                    .catch(() => undefined)
                }
                data-testid="use-deterministic-instead"
              >
                {useDeterministic.isPending
                  ? "Planning…"
                  : "Use the deterministic plan instead"}
              </Button>
            </>
          ) : null}

          <Button
            variant="ghost"
            icon="trash"
            data-testid="delete-cycle"
            onClick={() =>
              openSheet(
                (close) => (
                  <DiscardConfirm
                    onConfirm={() => discard.mutateAsync()}
                    close={close}
                    reviewDraft={reviewDraft}
                  />
                ),
                { kind: "center" },
              )
            }
          >
            {reviewDraft ? "Reject this plan" : "Discard this draft"}
          </Button>
        </section>
      ) : null}
    </main>
  );
}

export type { TrainingCycleStatus };
