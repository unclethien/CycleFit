"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import { z } from "zod";

import { Icon } from "@/components/icon";
import { Button, FieldError, TextField } from "@/components/nx";
import { getUiState, openSheet, type SheetHandle } from "@/features/ui/sheet-store";
import { cycleDayCount, planWeeks, type PlanWeek } from "@/lib/cycles/cycle-length";
import { formatDateRange } from "@/lib/cycles/describe";
import { TRAINING_CYCLE_STATUS_LABELS } from "@/lib/cycles/labels";
import {
  cycleEndDate,
  cyclePlanSchema,
  emptyCyclePlan,
  type CyclePlan,
  type CyclePlanExerciseInput,
  type CyclePlanInput,
  type TrainingCycleStatus,
} from "@/lib/cycles/plan-input";
import { relayWeekByWeekday } from "@/lib/cycles/relay-week";
import { profileToday } from "@/lib/dates/profile-today";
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
import { useUnsavedGuard } from "./use-unsaved-guard";

/**
 * The manual cycle builder (PRODUCT_SPEC §13).
 *
 * One `useForm` over the whole cycle's tree, because the schema's rules are
 * cross-day — one distinct offset per date, without gaps — and cannot be
 * checked a day at a time. `FormProvider` is what keeps that from turning into twenty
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
        // Round-tripped untouched, so saving a plan never strips who owns a load.
        ...(exercise.targetLoadSource == null
          ? {}
          : { targetLoadSource: exercise.targetLoadSource }),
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
    <div className="grid gap-4" data-testid="delete-cycle-confirm">
      <div>
        <h3>{reviewDraft ? "Reject this plan?" : "Discard this draft?"}</h3>
        <p className="text-[15px] leading-normal text-nx-muted">
          The cycle and every day on it are removed. Nothing has been logged against a
          draft, so there is nothing else to lose.
          {reviewDraft
            ? " The cycle you finished stays measured, and you can plan the next one again from its review."
            : ""}
        </p>
      </div>
      <FieldError message={error ?? undefined} testId="delete-error" />
      <div className="grid gap-2">
        <Button
          variant="danger"
          icon="trash"
          className="w-full"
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
        <Button
          variant="ghost"
          className="w-full"
          onClick={close}
          data-autofocus
          data-testid="delete-cycle-cancel"
        >
          Keep it
        </Button>
      </div>
    </div>
  );
}

/** The dates one plan week covers, or null while the start date is unreadable. */
function weekRange(startsOn: string | undefined, week: PlanWeek): string | null {
  if (!startsOn || !isLocalDate(startsOn)) return null;
  return formatDateRange(
    cycleEndDate(startsOn, week.first + 1),
    cycleEndDate(startsOn, week.last + 1),
  );
}

/** The day indexes one plan week holds, in order. */
function dayIndexes(week: PlanWeek): number[] {
  return Array.from(
    { length: week.last - week.first + 1 },
    (_, day) => week.first + day,
  );
}

/** Whether the start date input holds a whole date yet. */
function isLocalDate(value: string): boolean {
  return z.iso.date().safeParse(value).success;
}

export function CycleEditor({
  cycle,
  aiEnabled = false,
  unitSystem = "imperial",
  changeMenu = null,
  exitControl = null,
  coachEntry = null,
  firstCycle = cycle?.firstCycle ?? false,
  timeZone = null,
}: {
  cycle?: EditableCycle;
  /**
   * The profile's zone, which decides what "today" is for a new plan's first
   * day: the server dates the plan and the Today screen in it. Without one the
   * device's own date stands in.
   */
  timeZone?: string | null;
  /**
   * Whether a new plan is sized as a first cycle, through the first Sunday at
   * least 13 days out. A saved cycle carries its own answer; only `/plan/new` passes this.
   */
  firstCycle?: boolean;
  /** Whether asking a model again is on the table; see the banner. */
  aiEnabled?: boolean;
  /**
   * The unit the change panel and the exercise sheet read stored kilograms in.
   * Imperial by default, which is the profile column's own default.
   */
  unitSystem?: UnitSystem;
  /**
   * The header's one ⋯ for an active cycle: swap, rewrite, reset, end and
   * delete, each opening its flow in a sheet. Mounted by the page because only
   * it knows which of them the plan can offer, and the flows need the offline
   * queue's provider, which the editor itself does not.
   */
  changeMenu?: ReactNode;
  /**
   * Delete for an ended plan, mounted by the page for the same reasons: it
   * knows whether anything was logged on the plan, and the control needs the
   * offline queue's provider.
   */
  exitControl?: ReactNode;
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
        ? (emptyCyclePlan(
            profileToday(timeZone),
            cycleDayCount(profileToday(timeZone), { first: firstCycle }),
          ) as CyclePlanInput)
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

  /** Where each seeded load came from, as the server read it when the plan loaded. */
  const loadNotes = new Map(
    (cycle?.days ?? []).flatMap((day) =>
      day.exercises.flatMap((exercise) =>
        exercise.loadSourceNote
          ? [[exercise.id, exercise.loadSourceNote] as const]
          : [],
      ),
    ),
  );

  const [patternSlugs, setPatternSlugs] = useState(
    () =>
      new Map(
        (cycle?.days ?? []).flatMap((day) =>
          day.exercises.map(
            (exercise) =>
              [exercise.exerciseId, exercise.primaryPatternSlug ?? null] as const,
          ),
        ),
      ),
  );

  const startsOn = useWatch({ control: form.control, name: "startsOn" });

  const isDraft = cycle === undefined || cycle.status === "draft";

  /**
   * How many days the plan has, kept beside the form rather than watched from
   * it: watching `days` would re-render the whole editor on every keystroke in
   * any card, and the count only moves when the days are laid again below.
   */
  const [dayCount, setDayCount] = useState(() => form.getValues("days").length);

  /**
   * Bumped whenever the days are laid again, so every card remounts on the new
   * days instead of keeping its field arrays from the old ones.
   */
  const [layout, setLayout] = useState(0);

  /** The start date the days on screen are laid out for. */
  const [laidFrom, setLaidFrom] = useState(() => form.getValues("startsOn"));

  /**
   * A first-cycle draft runs to the first Sunday at least 13 days out, so a new
   * start date can change its length. When it does, the days are laid again by
   * weekday from the plan's last full week, so Monday's workout stays on a
   * Monday. When the length stays the same the days keep their places, as they
   * always have.
   */
  function startDateChanged(next: string) {
    if (!isLocalDate(next)) return;
    const previous = laidFrom;
    setLaidFrom(next);
    if (!firstCycle || !isDraft || !isLocalDate(previous)) return;

    const nextCount = cycleDayCount(next, { first: true });
    const days = form.getValues("days");
    if (nextCount === days.length) return;

    form.setValue("days", relayWeekByWeekday(days, previous, next, nextCount), {
      shouldDirty: true,
    });
    setDayCount(nextCount);
    setLayout((current) => current + 1);
  }

  const weeks = planWeeks(dayCount);

  /**
   * The cycle this editor is saving into, which a first save can create.
   *
   * Held in state rather than read off the prop because a save no longer always
   * navigates: when newer edits are on screen the editor stays where it is, and
   * the next save has to edit the cycle the last one created instead of making
   * a second one.
   */
  const [cycleId, setCycleId] = useState<string | null>(cycle?.id ?? null);

  /**
   * Why a save was asked for, which decides what happens after it lands.
   *
   * A save on its own is the end of the action, so it returns to the saved
   * cycle's own screen. A save on the way to starting is a step, and
   * navigating there would unmount the editor mid-flight and strand the
   * activation that was the point of the tap.
   */
  type SaveIntent = "save" | "start";

  const save = useMutation({
    mutationFn: ({ plan }: { plan: CyclePlan; intent: SaveIntent }) =>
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
       * newer than the server's copy. Marking the form clean would then let a
       * start activate a plan the user has already changed — silently, since
       * the screen still shows the newer one — and navigating or resetting
       * would discard the edits outright. So when the values have moved on,
       * this does neither: the edits stay and the form stays dirty. The start
       * path checks the same fingerprint again before it activates anything.
       */
      if (planFingerprint(form.getValues()) !== planFingerprint(submitted.plan)) return;

      // Re-baselined on the values themselves rather than on the submitted
      // payload: they are equal here, and the form's own shape is what its
      // dirty comparison is made against.
      form.reset(form.getValues());

      // The start path navigates to /today once the cycle is actually live.
      if (submitted.intent === "start") return;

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
    /**
     * The id comes from the caller rather than from the prop: a draft saved
     * for the first time on the way to starting exists only as the id its
     * POST handed back, and the prop is still undefined.
     */
    mutationFn: (id: string) =>
      fetchJson<{ activatedAt: string }>(`/api/cycles/${id}/activate`, {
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

  const endsOn =
    startsOn && isLocalDate(startsOn) ? cycleEndDate(startsOn, dayCount) : null;

  /** Whether the screen is showing something the server has not been told about. */
  const unsaved = form.formState.isDirty;
  useUnsavedGuard(unsaved);

  /**
   * A start that stopped because the plan moved while it was being saved.
   *
   * The edits are kept and nothing is activated: the alternative is to begin a
   * cycle of a plan the user can see they have already changed.
   */
  const [staleStart, setStaleStart] = useState(false);

  /**
   * One operation on this cycle at a time, decided synchronously.
   *
   * Every action below writes the same row — a save edits it, a start saves
   * and then activates it, regenerating and the deterministic swap replace it,
   * and a discard deletes it. `busy` disables their controls, but only from
   * the render that follows the first tap: two taps dispatched before React
   * re-renders both read an enabled button, and on a new draft that is two
   * validations and two POSTs, leaving a second cycle behind. A ref is the
   * only thing already true by the time the second handler runs.
   *
   * Held by whichever action took it until that action is finished — for a
   * start, across both its save and its activation, because they are one
   * operation and a save landing between them is exactly what must not happen.
   */
  const operationInFlight = useRef(false);

  function beginOperation(): boolean {
    if (operationInFlight.current) return false;
    operationInFlight.current = true;
    return true;
  }

  function endOperation(): void {
    operationInFlight.current = false;
  }

  /**
   * The sheets this editor opened, so a start can take them off the screen.
   *
   * Sheets render outside the form, so the fieldset that locks the editor
   * cannot reach them: one left open writes into the plan through `setValue`
   * for as long as it is up, including while the activation it would
   * invalidate is in flight. Tracked by handle rather than closed with
   * `closeAll()` so this only ever dismisses its own sheets, never something
   * another feature put on the stack.
   */
  const editorSheets = useRef(new Set<SheetHandle>());

  function trackSheet(handle: SheetHandle): void {
    // Sheets closed by their own button, the backdrop or Escape never come
    // back through the handle, so stale ones are pruned as new ones arrive.
    const open = new Set(getUiState().sheets.map((sheet) => sheet.id));
    for (const tracked of editorSheets.current) {
      if (!open.has(tracked.id)) editorSheets.current.delete(tracked);
    }
    editorSheets.current.add(handle);
  }

  function dismissEditorSheets(): void {
    for (const handle of editorSheets.current) handle.close();
    editorSheets.current.clear();
  }

  const [starting, setStarting] = useState(false);

  /**
   * Starting the plan that is on screen: validate, save what is not saved, and
   * activate the cycle that was actually persisted.
   *
   * The save and the activation touch the same row, and the replacement
   * actions below delete it outright, so the whole thing runs as one busy
   * lifetime with the editor locked. A draft the server already holds is
   * activated as it stands — there is nothing to send, and re-validating a
   * plan the user has not touched could only refuse a cycle they were
   * previously able to start.
   */
  async function startPlan(): Promise<void> {
    if (!beginOperation()) return;
    setStarting(true);
    setStaleStart(false);

    /**
     * Taken off the screen before anything is sent, and for the whole
     * operation rather than for the save alone.
     *
     * The fingerprint check below catches a plan that moved while it was
     * being stored, but nothing catches one that moves after that check and
     * before the activation lands — and an open settings sheet can still
     * write during exactly that window. Removing the sheets is what closes
     * it; the check stays as the second line.
     */
    dismissEditorSheets();

    try {
      if (cycleId !== null && !unsaved) {
        await activate.mutateAsync(cycleId);
        return;
      }

      let target: string | undefined;

      // `handleSubmit` is what runs the resolver, so an invalid plan never
      // reaches the save — and therefore never reaches activation either.
      await form.handleSubmit(async (values) => {
        const saved = await save.mutateAsync({ plan: values, intent: "start" });

        /**
         * The plan as it stands NOW, against the plan that was just stored.
         *
         * The editor is locked while this runs, but a sheet opened before the
         * tap renders outside it and writes through `setValue` regardless. If
         * one did, the saved cycle is no longer what the screen shows, and
         * activating it would start the wrong plan.
         */
        if (planFingerprint(form.getValues()) !== planFingerprint(values)) {
          setStaleStart(true);
          return;
        }

        target = saved.cycleId;
      })();

      if (target === undefined) return;

      await activate.mutateAsync(target);
    } catch {
      // Both mutations carry their own error, and both are reported below.
    } finally {
      endOperation();
      setStarting(false);
    }
  }

  /**
   * Whether anything is already touching this cycle.
   *
   * The visible half of the guard above: the ref refuses a second action, and
   * this dims the controls so one is not invited in the first place.
   */
  const busy =
    starting ||
    save.isPending ||
    activate.isPending ||
    regenerate.isPending ||
    useDeterministic.isPending ||
    discard.isPending;

  /**
   * The cycle this draft was planned to follow, and how it differs from it.
   *
   * Both are read defensively: a draft written by an older build carries
   * neither, and a plan screen that threw on one would take the editor down
   * with it.
   */
  const previousCycleId = cycle?.previousCycleId ?? null;
  const diff = cycle?.diff ?? null;
  /** A draft the user is being asked to accept in place of the last cycle. */
  const reviewDraft = isDraft && previousCycleId !== null;

  return (
    <main className="nx-page">
      <header className="nx-pagehdr">
        <Link href="/plan" className="nx-iconbtn" aria-label="Back to plan">
          <Icon name="chevronLeft" />
        </Link>
        <div>
          <h1>{cycle === undefined ? "New cycle" : "Cycle"}</h1>
          <p className="nx-pagehdr-sub">
            {startsOn && endsOn
              ? formatDateRange(startsOn, endsOn)
              : `${dayCount} days`}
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
        {cycle?.status === "active" ? changeMenu : null}
      </header>

      <div className="grid gap-4">
        {cycle === undefined ? null : (
          <GeneratedDraftBanner
            source={cycle.source}
            draft={cycle.draft}
            aiEnabled={aiEnabled}
            regenerating={regenerate.isPending}
            // Replacing the draft while it is being saved or started would race
            // the request already in flight against the row it deletes.
            disabled={busy}
            error={regenerate.isError ? regenerate.error.message : null}
            showWarnings={previousCycleId === null || diff === null}
            isDraft={isDraft}
            // A saved edit advances the draft's revision, and an unsaved one is
            // only on screen; either is lost when the plan is drawn again.
            edited={unsaved || cycle.revision > 0}
            onRegenerate={() => {
              if (!beginOperation()) return;
              regenerate
                // A draft that follows a cycle is planned again from that
                // cycle's review, which is where its allowed actions live. The
                // draft on screen is named so a request the connection cuts is
                // read back as the new draft, not mistaken for this one.
                .mutateAsync({ regenerate: true, previousCycleId, replacing: cycle.id })
                .then((generated) => {
                  router.push(`/plan/${generated.cycleId}`);
                  router.refresh();
                })
                .catch(() => undefined)
                .finally(endOperation);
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
          <section
            className="nx-box nx-editor-locked"
            data-testid="cycle-locked-notice"
          >
            <Icon name="lock" />
            <p>
              This cycle is {TRAINING_CYCLE_STATUS_LABELS[cycle.status]}. Sessions are
              logged against its exercises, so it can no longer be edited.
            </p>
          </section>
        ) : null}

        {cycle !== undefined ? coachEntry : null}

        {cycle?.status === "archived" ? exitControl : null}

        <FormProvider {...form}>
          <form
            noValidate
            className="grid gap-4"
            data-testid="cycle-form"
            onSubmit={(event) => {
              setStaleStart(false);

              // A save started while a start is mid-flight would land between
              // that start's own save and its activation.
              if (!beginOperation()) {
                event.preventDefault();
                return;
              }

              // The `.catch` discards the rejection at this call site only; the
              // mutation's own isError/error still drive the message below.
              void form
                .handleSubmit((values) =>
                  save
                    .mutateAsync({ plan: values, intent: "save" })
                    .catch(() => undefined),
                )(event)
                // Released on a refused validation too, where no request was
                // ever made and the user is expected to fix it and try again.
                .finally(endOperation);
            }}
          >
            {/*
              Locked while a start runs, and not while an ordinary save does: a
              save leaves the user typing and keeps whatever they type, but a
              start is about to make this plan live and must not have the plan
              change underneath it.
            */}
            <fieldset
              disabled={!isDraft || starting}
              data-locked={!isDraft || undefined}
              className="grid gap-4"
            >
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
                          startDateChanged(event.target.value);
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

              {/* The cycle as a history read top to bottom: each plan week a
                  rail, each day a node on it, the workout days boxes off it. */}
              {weeks.map((week, index) => {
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
                          loadNotes={loadNotes}
                          patternSlugs={patternSlugs}
                          onOpenSheet={trackSheet}
                          onNameExercise={(exercise) => {
                            setExerciseNames((current) =>
                              new Map(current).set(exercise.id, exercise.name),
                            );
                            setLateralities((current) =>
                              new Map(current).set(
                                exercise.id,
                                exercise.laterality ?? null,
                              ),
                            );
                            setModalities((current) =>
                              new Map(current).set(
                                exercise.id,
                                exercise.modality ?? null,
                              ),
                            );
                            setPatternSlugs((current) =>
                              new Map(current).set(
                                exercise.id,
                                exercise.primaryPatternSlug ?? null,
                              ),
                            );
                          }}
                        />
                      ))}
                    </ol>
                  </section>
                );
              })}
            </fieldset>

            {isDraft ? (
              // The merge box: what starting does, then the one thing to do
              // next (DESIGN_SYSTEM §6). Starting is what the draft is for and
              // saving is how it waits; starting saves first, so the secondary
              // action is never a prerequisite.
              <section
                className="nx-box nx-merge"
                data-rail
                aria-label="Start this plan"
              >
                <div
                  className="nx-merge-status"
                  data-state={
                    Object.keys(form.formState.errors).length > 0 ||
                    save.isError ||
                    activate.isError
                      ? "error"
                      : undefined
                  }
                >
                  <span className="nx-merge-icon" aria-hidden="true">
                    <Icon name="play" />
                  </span>
                  <div>
                    <h2 className="nx-merge-title">
                      {unsaved
                        ? "Unsaved changes"
                        : cycleId === null
                          ? "Not saved yet"
                          : "Saved as a draft"}
                    </h2>
                    <p className="nx-merge-text">
                      Starting saves what is on screen and makes this the plan Today
                      follows.
                    </p>
                  </div>
                </div>

                <div className="nx-merge-acts">
                  <FieldError
                    message={form.formState.errors.days?.message}
                    testId="days-error"
                  />

                  <FieldError
                    message={save.isError ? save.error.message : undefined}
                    testId="save-error"
                  />

                  <FieldError
                    message={activate.isError ? activate.error.message : undefined}
                    testId="activate-error"
                  />

                  <FieldError
                    message={
                      staleStart
                        ? "The plan changed while it was being saved, so it was not started. Your changes are saved on screen — start it again to begin this version."
                        : undefined
                    }
                    testId="start-stale-edits"
                  />

                  <Button
                    variant="primary"
                    icon="play"
                    className="nx-go"
                    disabled={busy}
                    onClick={() => void startPlan()}
                    data-testid="activate-cycle"
                  >
                    {starting ? "Starting…" : "Start this plan"}
                  </Button>

                  <Button
                    type="submit"
                    variant="tinted"
                    icon="check"
                    className="nx-go"
                    disabled={busy}
                    data-testid="save-cycle"
                  >
                    {save.isPending && !starting ? "Saving…" : "Save draft"}
                  </Button>

                  {cycle !== undefined && cycle.status === "draft" ? (
                    <>
                      {/* Only a model's plan has a deterministic alternative to
                          fall back to: the engine's own draft already is one. */}
                      {reviewDraft &&
                      cycle.source === "ai" &&
                      previousCycleId !== null ? (
                        <>
                          <FieldError
                            message={
                              useDeterministic.isError
                                ? useDeterministic.error.message
                                : undefined
                            }
                            testId="use-deterministic-instead-error"
                          />
                          <Button
                            icon="clipboard"
                            className="nx-go"
                            disabled={busy}
                            onClick={() => {
                              if (!beginOperation()) return;
                              void useDeterministic
                                .mutateAsync(previousCycleId)
                                .catch(() => undefined)
                                .finally(endOperation);
                            }}
                            data-testid="use-deterministic-instead"
                          >
                            {useDeterministic.isPending
                              ? "Planning…"
                              : "Use the standard plan instead"}
                          </Button>
                        </>
                      ) : null}

                      <Button
                        variant="ghost"
                        icon="trash"
                        className="nx-merge-discard"
                        disabled={busy}
                        data-testid="delete-cycle"
                        onClick={() =>
                          trackSheet(
                            openSheet(
                              (close) => (
                                <DiscardConfirm
                                  onConfirm={async () => {
                                    /**
                                     * Checked here rather than on the button that
                                     * opened this: a confirmation already on
                                     * screen when something else begins is outside
                                     * the editor, and none of the dimming below
                                     * reaches it.
                                     */
                                    if (!beginOperation()) {
                                      throw new Error(
                                        "Something else is changing this plan just now. Try again in a moment.",
                                      );
                                    }
                                    try {
                                      return await discard.mutateAsync();
                                    } finally {
                                      endOperation();
                                    }
                                  }}
                                  close={close}
                                  reviewDraft={reviewDraft}
                                />
                              ),
                              { kind: "center" },
                            ),
                          )
                        }
                      >
                        {reviewDraft ? "Reject this plan" : "Discard this draft"}
                      </Button>
                    </>
                  ) : null}
                </div>
              </section>
            ) : null}
          </form>
        </FormProvider>
      </div>
    </main>
  );
}

export type { TrainingCycleStatus };
