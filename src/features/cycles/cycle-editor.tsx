"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { FormProvider, useForm, useWatch } from "react-hook-form";

import { Icon } from "@/components/icon";
import {
  dismissActionToast,
  getUiState,
  openSheet,
  type SheetHandle,
} from "@/features/ui/sheet-store";
import { cycleDayCount, planWeeks } from "@/lib/cycles/cycle-length";
import { TRAINING_CYCLE_STATUS_LABELS } from "@/lib/cycles/labels";
import {
  cycleEndDate,
  cyclePlanSchema,
  emptyCyclePlan,
  type CyclePlan,
  type CyclePlanInput,
  type TrainingCycleStatus,
} from "@/lib/cycles/plan-input";
import { relayWeekByWeekday } from "@/lib/cycles/relay-week";
import { profileToday } from "@/lib/dates/profile-today";
import { useGenerateFirstCycle } from "@/lib/cycles/generate";
import type { PlanProblem } from "@/domain/workouts/planned-targets";
import { fetchJson } from "@/lib/query/fetch-json";
import { cycleKeys, workoutKeys } from "@/lib/query/keys";
import { postDeterministicPlan } from "@/lib/reviews/review-client";
import { entryUnitFor, type UnitSystem } from "@/lib/workouts/load-units";
import type { EditableCycle } from "@/server/repositories/cycle-editor";

import { CycleEditorHeader, DatesAndGoalBox, PlanWeeks } from "./cycle-editor-sections";
import {
  fallbackReasonOf,
  isLocalDate,
  planFingerprint,
  toFormValues,
} from "./cycle-editor-values";
import { DayNavigation, EditorDayNavigation } from "./day-navigation";
import { DiscardConfirm } from "./discard-confirm";
import { GeneratedDraftBanner } from "./generated-draft-banner";
import { PlanDiffPanel } from "./plan-diff-panel";
import { PlanRecord } from "./plan-record";
import { PlanRefusedError, planRequest } from "./plan-request";
import {
  focusPlanRow,
  planTargetProblems,
  problemRowTestId,
} from "./plan-target-check";
import {
  StartPlanBar,
  StartPlanBox,
  StoredDraftActions,
  type StartErrors,
  type StartGate,
} from "./start-plan-box";
import { hasPlannedExercise, startBlockedBy, type RunningPlan } from "./start-gate";
import { useExerciseLookups } from "./use-exercise-lookups";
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

export function CycleEditor({
  cycle,
  aiEnabled = false,
  unitSystem = "imperial",
  changeMenu = null,
  exitControl = null,
  coachEntry = null,
  restrictionsNote = null,
  firstCycle = cycle?.firstCycle ?? false,
  timeZone = null,
  runningPlan = null,
}: {
  cycle?: EditableCycle;
  /**
   * The plan that is running, when there is one. A draft cannot start while
   * another plan runs, unless it is that plan's successor and that plan's
   * last day has passed; the editor says so instead of offering Start.
   */
  runningPlan?: RunningPlan | null;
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
  /**
   * What the lifter's restrictions keep out of their plans, read by the page
   * on the server. Shown on a draft only, at the top of the page's body.
   */
  restrictionsNote?: ReactNode;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  // Today's card reads the plan from the workout snapshot (the draft summary,
  // then the live plan), so every change to a plan refreshes both.
  const plansChanged = () => {
    void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
    void queryClient.invalidateQueries({ queryKey: workoutKeys.snapshots() });
  };

  const {
    exerciseNames,
    lateralities,
    modalities,
    assisteds,
    patternSlugs,
    loadNotes,
    nameExercise,
  } = useExerciseLookups(cycle);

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

  const startsOn = useWatch({ control: form.control, name: "startsOn" });

  /**
   * Whether any training day holds an exercise, kept beside the form and
   * moved only when the answer changes: watching every day would re-render
   * the whole editor on every keystroke in any card.
   */
  const [hasExercise, setHasExercise] = useState(() =>
    hasPlannedExercise(form.getValues("days")),
  );
  useEffect(
    () =>
      form.subscribe({
        formState: { values: true },
        callback: ({ values }) => setHasExercise(hasPlannedExercise(values.days)),
      }),
    [form],
  );

  const isDraft = cycle === undefined || cycle.status === "draft";

  /**
   * A plan that is live or finished, drawn as a record rather than a form: its
   * rows are what sessions were logged against, and a person changes it through
   * the Change plan menu, never by typing into it.
   */
  const record = cycle !== undefined && cycle.status !== "draft" ? cycle : null;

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
        ? planRequest<{ cycleId: string }>("/api/cycles", {
            method: "POST",
            body: JSON.stringify(plan),
          })
        : planRequest<{ cycleId: string }>(`/api/cycles/${cycleId}`, {
            method: "PUT",
            body: JSON.stringify(plan),
          }),
    onSuccess: (saved, submitted) => {
      setCycleId(saved.cycleId);
      plansChanged();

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

      // A save of the plan already on screen stays where it is: the push would
      // be to the address the page is at, which the router turns into a rewrite
      // of the current history entry and not a navigation.
      if (cycle?.id !== saved.cycleId) router.push(`/plan/${saved.cycleId}`);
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
      planRequest<{ activatedAt: string }>(`/api/cycles/${id}/activate`, {
        method: "POST",
      }),
    onSuccess: () => {
      plansChanged();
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
      plansChanged();
      router.push(`/plan/${result.cycleId}`);
      router.refresh();
    },
  });

  const discard = useMutation({
    mutationFn: () =>
      fetchJson<{ cycleId: string }>(`/api/cycles/${cycle?.id}`, { method: "DELETE" }),
    onSuccess: () => {
      plansChanged();
      router.push("/plan");
      router.refresh();
    },
  });

  const endsOn =
    startsOn && isLocalDate(startsOn) ? cycleEndDate(startsOn, dayCount) : null;

  /** Whether the screen is showing something the server has not been told about. */
  const unsaved = form.formState.isDirty;
  useUnsavedGuard(unsaved);

  // An Undo left on the toast line when the editor goes would act on a form
  // that is no longer on screen: it would say nothing and change nothing.
  useEffect(() => dismissActionToast, []);

  /**
   * A start that stopped because the plan moved while it was being saved.
   *
   * The edits are kept and nothing is activated: the alternative is to begin a
   * cycle of a plan the user can see they have already changed.
   */
  const [staleStart, setStaleStart] = useState(false);

  const [starting, setStarting] = useState(false);

  /**
   * Every row that stopped the last save or start, found by the editor before
   * sending or named by the server in its refusal. Cleared by the next edit:
   * the rows themselves keep saying what is still wrong with them.
   */
  const [problems, setProblems] = useState<PlanProblem[]>([]);
  useEffect(
    () =>
      form.subscribe({
        formState: { values: true },
        callback: () => setProblems((current) => (current.length === 0 ? current : [])),
      }),
    [form],
  );

  /**
   * The row to take the person to once the editor is unlocked again: a row
   * inside the fieldset a start disables cannot take focus until then.
   */
  const pendingFocus = useRef<PlanProblem | null>(null);
  useEffect(() => {
    if (starting || pendingFocus.current === null) return;
    focusPlanRow(problemRowTestId(pendingFocus.current, form.getValues("days")));
    pendingFocus.current = null;
  });

  function showProblems(list: PlanProblem[]): void {
    setProblems(list);
    pendingFocus.current = list.find((problem) => problem.dayIndex !== null) ?? null;
  }

  /**
   * The editor's own check, by the rule activation applies: a plan holding a
   * target its exercise cannot record is neither saved nor started.
   */
  function refusedHere(): boolean {
    const list = planTargetProblems(form.getValues("days"), {
      names: exerciseNames,
      modalities,
      assisteds,
    });
    if (list.length === 0) return false;
    showProblems(list);
    return true;
  }

  /** A refusal that named rows lists them; any other failure keeps its message. */
  function showRefusal(error: unknown): void {
    if (error instanceof PlanRefusedError) showProblems(error.problems);
  }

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

  /**
   * Which Start was pressed last, or whether the last thing was a save. A start
   * from the head of a long plan reports back at the head, and a start or save
   * from the foot reports at the foot: one set of messages, shown where the
   * person is looking, never both.
   */
  const [startFrom, setStartFrom] = useState<"top" | "bottom">("bottom");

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
  async function startPlan(from: "top" | "bottom"): Promise<void> {
    // A tap the lock refuses changes nothing, so the messages stay beside the
    // button whose operation is still running.
    if (!beginOperation()) return;
    setStartFrom(from);
    setStarting(true);
    setStaleStart(false);
    setProblems([]);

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
      if (refusedHere()) return;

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
    } catch (error) {
      // Both mutations carry their own error, and both are reported below; a
      // refusal that named rows is listed with them.
      showRefusal(error);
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

  function openDiscard(): void {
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
    );
  }

  /** A refusal that named rows is said by its list, which an edit clears. */
  const failure = (error: Error | null) =>
    error === null || error instanceof PlanRefusedError ? undefined : error.message;
  const startErrors: StartErrors = {
    daysError: form.formState.errors.days?.message,
    saveError: save.isError ? failure(save.error) : undefined,
    activateError: activate.isError ? failure(activate.error) : undefined,
    staleStart,
    problems,
  };
  const noErrors: StartErrors = {
    daysError: undefined,
    saveError: undefined,
    activateError: undefined,
    staleStart: false,
    problems: [],
  };
  const rowProblems = new Map(
    problems.flatMap((problem) =>
      problem.plannedExerciseId === null
        ? []
        : [[problem.plannedExerciseId, problem.reason] as const],
    ),
  );
  const showProblem = (problem: PlanProblem) =>
    focusPlanRow(problemRowTestId(problem, form.getValues("days")));
  const hasFormErrors = Object.keys(form.formState.errors).length > 0;

  const today = profileToday(timeZone);
  const blockedBy = startBlockedBy(
    runningPlan,
    { id: cycleId, previousCycleId },
    today,
  );
  const gate: StartGate =
    blockedBy !== null
      ? {
          kind: "running",
          plan: blockedBy,
          successor: previousCycleId === blockedBy.id,
          ended: today > blockedBy.endsOn,
        }
      : hasExercise
        ? { kind: "open" }
        : { kind: "empty" };

  return (
    <main className="nx-page">
      <CycleEditorHeader
        isNew={cycle === undefined}
        status={cycle?.status}
        isDraft={isDraft}
        startsOn={startsOn}
        endsOn={endsOn}
        dayCount={dayCount}
        changeMenu={changeMenu}
      />

      <div className="grid gap-4">
        {isDraft ? restrictionsNote : null}

        {record !== null ? (
          <DayNavigation
            startsOn={record.startsOn}
            today={today}
            days={[...record.days]
              .sort((a, b) => a.dayOffset - b.dayOffset)
              .map((day) => ({
                dayIndex: day.dayOffset,
                name: day.name,
                isRest: day.isRest,
              }))}
          />
        ) : startsOn && isLocalDate(startsOn) ? (
          <EditorDayNavigation
            control={form.control}
            startsOn={startsOn}
            today={today}
          />
        ) : null}

        {isDraft ? (
          <StartPlanBar
            errors={startFrom === "top" ? startErrors : noErrors}
            formInvalid={startFrom === "top" && hasFormErrors}
            busy={busy}
            starting={starting}
            gate={gate}
            onStart={() => void startPlan("top")}
            onShowProblem={showProblem}
          />
        ) : null}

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

        {record !== null ? (
          <section
            className="nx-box nx-editor-locked"
            data-testid="cycle-locked-notice"
          >
            <Icon name="lock" />
            <p>
              This cycle is {TRAINING_CYCLE_STATUS_LABELS[record.status]}.{" "}
              {record.status === "active"
                ? "To change it, use the Change plan menu at the top."
                : "It is a record of that plan, so it stays as it is."}
            </p>
          </section>
        ) : null}

        {cycle !== undefined ? coachEntry : null}

        {cycle?.status === "archived" ? exitControl : null}

        {record !== null ? (
          <PlanRecord cycle={record} unitSystem={unitSystem} />
        ) : (
          <FormProvider {...form}>
            <form
              noValidate
              className="grid gap-4"
              data-testid="cycle-form"
              onSubmit={(event) => {
                setStaleStart(false);
                setProblems([]);

                // A save started while a start is mid-flight would land between
                // that start's own save and its activation.
                if (!beginOperation()) {
                  event.preventDefault();
                  return;
                }
                setStartFrom("bottom");

                if (refusedHere()) {
                  event.preventDefault();
                  endOperation();
                  return;
                }

                // The `.catch` discards the rejection at this call site only; the
                // mutation's own isError/error still drive the message below.
                void form
                  .handleSubmit((values) =>
                    save
                      .mutateAsync({ plan: values, intent: "save" })
                      .catch(showRefusal),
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
              <fieldset disabled={starting} className="grid gap-4">
                <DatesAndGoalBox
                  firstCycle={firstCycle}
                  isDraft={isDraft}
                  dayCount={dayCount}
                  onStartDateChange={startDateChanged}
                />

                <PlanWeeks
                  weeks={weeks}
                  layout={layout}
                  startsOn={startsOn}
                  unitSystem={unitSystem}
                  exerciseNames={exerciseNames}
                  lateralities={lateralities}
                  modalities={modalities}
                  assisteds={assisteds}
                  loadNotes={loadNotes}
                  rowProblems={rowProblems}
                  patternSlugs={patternSlugs}
                  onOpenSheet={trackSheet}
                  onNameExercise={nameExercise}
                />
              </fieldset>

              <StartPlanBox
                unsaved={unsaved}
                saved={cycleId !== null}
                hasFormErrors={hasFormErrors}
                {...(startFrom === "top" ? noErrors : startErrors)}
                busy={busy}
                starting={starting}
                saving={save.isPending && !starting}
                gate={gate}
                onStart={() => void startPlan("bottom")}
                onShowProblem={showProblem}
              >
                {cycle !== undefined && cycle.status === "draft" ? (
                  <StoredDraftActions
                    offerStandardPlan={
                      reviewDraft && cycle.source === "ai" && previousCycleId !== null
                    }
                    standardPlanError={
                      useDeterministic.isError
                        ? useDeterministic.error.message
                        : undefined
                    }
                    standardPlanPending={useDeterministic.isPending}
                    busy={busy}
                    rejecting={reviewDraft}
                    onUseStandardPlan={() => {
                      if (previousCycleId === null || !beginOperation()) return;
                      void useDeterministic
                        .mutateAsync(previousCycleId)
                        .catch(() => undefined)
                        .finally(endOperation);
                    }}
                    onDiscard={openDiscard}
                  />
                ) : null}
              </StartPlanBox>
            </form>
          </FormProvider>
        )}
      </div>
    </main>
  );
}

export type { TrainingCycleStatus };
