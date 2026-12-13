"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  useForm,
  useWatch,
  type FieldErrors,
  type UseFormReturn,
} from "react-hook-form";

import { Button } from "@/components/nx";
import { PlanWaiting, type PlanWaitingMood } from "@/features/onboarding/plan-waiting";
import {
  aboutYouSummary,
  equipmentChoiceSummary,
  keptOutPatternLabels,
  restrictionNoteTexts,
  yourWeekSummary,
} from "@/features/onboarding/setup-summary";
import { AboutYouStep } from "@/features/onboarding/steps/about-you-step";
import { EquipmentStep } from "@/features/onboarding/steps/equipment-step";
import { StartStep } from "@/features/onboarding/steps/start-step";
import { YourWeekStep } from "@/features/onboarding/steps/your-week-step";
import { openSheet } from "@/features/ui/sheet-store";
import {
  awaitWrittenCycle,
  mayHaveLandedAnyway,
  type PollPace,
} from "@/lib/cycles/await-written-cycle";
import { useGenerateFirstCycle } from "@/lib/cycles/generate";
import { startDateIssue } from "@/lib/cycles/start-date";
import { todayLocalDate } from "@/lib/dates/local-date";
import {
  answersFingerprint,
  clearOnboardingDraft,
  readOnboardingDraft,
  readOnboardingDraftText,
  type OnboardingDraft,
  writeOnboardingDraft,
} from "@/lib/onboarding/draft-storage";
import {
  onboardingSchema,
  type Onboarding,
  type OnboardingInput,
} from "@/lib/onboarding/profile";
import { deviceTimeZone } from "@/lib/profile/timezone";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { fetchJson } from "@/lib/query/fetch-json";
import { cycleKeys, onboardingKeys, settingsKeys } from "@/lib/query/keys";
import type { OnboardingState } from "@/server/repositories/profile";
import type { EquipmentOption } from "@/server/repositories/taxonomy";

/**
 * Onboarding (PRODUCT_SPEC §1 journey 3, FRONTEND_DATA_ARCHITECTURE.md §6).
 *
 * Four steps over one form. The steps are client-side navigation and nothing
 * else: there is a single `useForm`, a single `onboardingSchema` and a single
 * `PUT` fired from the last step, so a half-finished wizard writes nothing to
 * the server and the write stays idempotent — `PUT` replaces the whole answer.
 *
 * Unsubmitted answers are mirrored to `sessionStorage` tagged with the current
 * account's cookie id so a refresh does not discard them, and cleared on save,
 * sign-out or account change. The server stays the one source of truth: the
 * draft is only what this tab typed and has not sent yet.
 *
 * Validation runs through `onboardingSchema`, the same module the Route Handler
 * re-validates with (§6). The client copy is a courtesy to the person typing;
 * the server's is the one that counts, and they cannot drift because there is
 * only one.
 *
 * The start date is the one value on screen that is not part of that schema: it
 * describes the cycle generated after the profile is saved, not the profile.
 *
 * When a lifter who already has a running or draft plan arrives from Settings
 * (`mode === "settings"`), steps can be opened in any order, the start-date
 * card is hidden, and saving returns to Settings without generating a plan.
 */

/**
 * Which fields each step owns. `Continue` triggers exactly these, so a step is
 * never refused for a field the user cannot see.
 *
 * The one cross-field rule in the schema — the `superRefine` reporting on
 * `workoutsPerWeek` — reads `availableDays` too, and both sit in step two.
 */
const STEPS = [
  {
    title: "About you",
    settingsTitle: "About you",
    fields: [
      "unitSystem",
      "heightCm",
      "bodyweightKg",
      "primaryGoal",
      "trainingExperience",
    ],
  },
  {
    title: "Your week",
    settingsTitle: "Your week",
    fields: [
      "availableDays",
      "workoutsPerWeek",
      "maxWorkoutMinutes",
      "includeCardio",
      "restPreference",
    ],
  },
  {
    title: "Equipment",
    settingsTitle: "Equipment",
    fields: ["equipmentSlugs", "restrictions"],
  },
  {
    title: "Start",
    settingsTitle: "Variety",
    fields: ["noveltyPreference"],
  },
] as const satisfies readonly {
  title: string;
  settingsTitle: string;
  fields: readonly (keyof OnboardingInput)[];
}[];

export type OnboardingCatalogs = {
  equipment: EquipmentOption[];
  movementPatterns: { id: string; name: string; slug: string }[];
};

export type OnboardingMode = "first-run" | "settings";

/**
 * How the waiting screen keeps time.
 *
 * `slowAfterMs` is when its copy stops promising "under a minute": the quick
 * planner answers in about half of it, so a wait that reaches it is a real
 * one and is told so. The poll is what runs after a connection has given up on
 * the generate call (`mayHaveLandedAnyway`): two minutes of reads, five
 * seconds apart, which covers the planner's own request budget plus one
 * repair. Tests hand in a faster pace; the screen is otherwise the same.
 */
export type WaitingPace = PollPace & { slowAfterMs: number };

export const WAITING_PACE: WaitingPace = {
  slowAfterMs: 30_000,
  attempts: 24,
  intervalMs: 5_000,
};

/**
 * A server message ends its own sentence before ours starts: "Request failed
 * (500)" arrives without a full stop, and would otherwise run into the next.
 */
function asSentence(message: string): string {
  const text = message.trim();
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

/**
 * The generic text `fetchJson` falls back to when a response carries no message
 * of its own. That text stays as it is because the sync engine matches it; this
 * screen recognises it instead and says what happened in plain words.
 */
const GENERIC_HTTP_FAILURE = /^Request failed \(\d+\)$/;

/**
 * Turns a low-level transport or gateway error into a plain sentence while
 * keeping a specific server message, which already says what went wrong.
 */
function planningFailureText(error: Error): string {
  const text = error.message.trim();
  if (error instanceof TypeError || text === "" || GENERIC_HTTP_FAILURE.test(text)) {
    return "We could not build your plan. Check your connection and try again.";
  }
  return asSentence(text);
}

function defaultValuesFor(
  state: OnboardingState,
  today: string,
): Partial<OnboardingInput> {
  return {
    unitSystem: state.unitSystem,
    noveltyPreference: state.noveltyPreference,
    primaryGoal: state.primaryGoal ?? "",
    trainingExperience: state.trainingExperience ?? "beginner",
    ...(state.heightCm === null ? {} : { heightCm: state.heightCm }),
    /**
     * The weight is seeded only from a reading taken today. Saving this form
     * stamps today's date on whatever weight it carries, so a returning user
     * changing their schedule must not re-file a month-old number as today's.
     */
    ...(state.bodyweightKg === null || state.bodyweightMeasuredOn !== today
      ? {}
      : { bodyweightKg: state.bodyweightKg }),
    availableDays: state.availableDays ?? [],
    workoutsPerWeek: state.workoutsPerWeek ?? null,
    maxWorkoutMinutes: state.maxWorkoutMinutes ?? 60,
    includeCardio: state.includeCardio,
    restPreference: state.restPreference,
    equipmentSlugs: state.equipmentSlugs,
    restrictions: state.restrictions.map((restriction) => ({
      description: restriction.description,
      ...(restriction.movementPatternSlug === null
        ? {}
        : { movementPatternSlug: restriction.movementPatternSlug }),
    })),
  };
}

/**
 * Keeps only the equipment and movement patterns the catalogue still holds.
 *
 * A slug the catalogue no longer lists cannot be shown, so it could never be
 * unticked, and the server refuses a save that names it. A restriction tied to
 * such a pattern keeps its words as a note, as the database does when a pattern
 * is removed.
 */
function withinCatalogs(
  values: Partial<OnboardingInput>,
  catalogs: OnboardingCatalogs,
): Partial<OnboardingInput> {
  const equipment = new Set(catalogs.equipment.map((item) => item.slug));
  const patterns = new Set(catalogs.movementPatterns.map((pattern) => pattern.slug));
  return {
    ...values,
    ...(values.equipmentSlugs === undefined
      ? {}
      : {
          equipmentSlugs: values.equipmentSlugs.filter((slug) => equipment.has(slug)),
        }),
    ...(values.restrictions === undefined
      ? {}
      : {
          restrictions: values.restrictions.map(
            ({ description, movementPatternSlug }) =>
              movementPatternSlug !== undefined && patterns.has(movementPatternSlug)
                ? { description, movementPatternSlug }
                : { description },
          ),
        }),
  };
}

/** The saved answers as the form shows them, before any draft is laid over. */
function savedAnswersFor(
  state: OnboardingState,
  today: string,
  catalogs: OnboardingCatalogs,
): Partial<OnboardingInput> {
  return withinCatalogs(defaultValuesFor(state, today), catalogs);
}

type OnboardingFormProps = {
  state: OnboardingState;
  catalogs: OnboardingCatalogs;
  pace?: WaitingPace;
  mode?: OnboardingMode;
};

/** Session storage sends no event within its own tab, so there is nothing to hear. */
function subscribeToNothing(): () => void {
  return () => undefined;
}

/**
 * Opens the wizard on the answers this tab typed before a refresh, if any.
 *
 * The server cannot see session storage, so the page is rendered and hydrated
 * without a draft (`undefined` below), and the first client render reads the
 * stored text. That first reading is kept: the draft the wizard writes as the
 * lifter types must never remount it. When a draft for this account was found,
 * the wizard mounts again on it before anyone has touched the page.
 */
export function OnboardingForm(props: OnboardingFormProps) {
  const text = useSyncExternalStore<string | null | undefined>(
    subscribeToNothing,
    readOnboardingDraftText,
    () => undefined,
  );
  const [opened, setOpened] = useState<{ draft: OnboardingDraft | null } | null>(null);
  if (opened === null && text !== undefined) {
    const stored = readOnboardingDraft(undefined, text);
    /**
     * A draft started from answers that have been saved over since, from
     * Settings or another tab, is dropped: the answers saved later win.
     */
    const basis = answersFingerprint(
      savedAnswersFor(props.state, todayLocalDate(), props.catalogs),
    );
    const current = stored !== null && stored.basis === basis ? stored : null;
    if (stored !== null && current === null) clearOnboardingDraft();
    setOpened({ draft: current });
  }
  const draft = opened?.draft ?? null;
  return (
    <OnboardingWizard
      key={draft === null ? "fresh" : "restored"}
      {...props}
      draft={draft}
      draftRead={opened !== null}
    />
  );
}

function OnboardingWizard({
  state,
  catalogs,
  pace = WAITING_PACE,
  mode = "first-run",
  draft,
  draftRead,
}: OnboardingFormProps & {
  draft: OnboardingDraft | null;
  /**
   * Whether the stored draft has been read yet. Until it has, the page is the
   * server's paint being hydrated, and its untouched answers would otherwise
   * remove the draft it is about to open on.
   */
  draftRead: boolean;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const isSettingsEdit = mode === "settings";

  const today = todayLocalDate();
  const saved = savedAnswersFor(state, today, catalogs);
  const basis = answersFingerprint(saved);

  const form = useForm<OnboardingInput, unknown, Onboarding>({
    resolver: zodResolver(onboardingSchema),
    // Seeded from what was saved last time so re-opening onboarding edits the
    // existing answers. A blank form here would submit blanks over them.
    // A stored draft is laid over them: it is what this tab typed since.
    defaultValues: { ...saved, ...withinCatalogs(draft?.values ?? {}, catalogs) },
  });

  const [step, setStep] = useState(draft?.step ?? 0);
  /**
   * Errors stay quiet until a step has been refused once, and that step then
   * validates as you type. Cleared on every move so the next step starts quiet.
   */
  const [refused, setRefused] = useState(false);
  /**
   * Set by Edit on the read-back: the step was already answered once, so its
   * Continue goes straight back to the answers instead of through the steps
   * after it, which passed their checks on the way there.
   */
  const [editing, setEditing] = useState(false);
  const [startsOn, setStartsOn] = useState(draft?.startsOn ?? today);
  const [startsOnIssue, setStartsOnIssue] = useState<string | null>(null);
  const sending = useRef(false);
  /**
   * What the waiting screen says. `slow` flips after `pace.slowAfterMs` of one
   * wait; `recovering` while the cycle list is being read back after the
   * connection dropped the generate call. Both are reset when a wait starts.
   */
  const [slow, setSlow] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const stepHeadingRef = useRef<HTMLHeadingElement>(null);
  const previousStepRef = useRef(step);
  /** Set once the answers are on the server: nothing is worth keeping after. */
  const savedRef = useRef(false);

  /**
   * Aborted when this screen unmounts. The landing is a mutation, and a
   * mutation runs on after the component that started it has gone; without
   * this it would keep reading the cycle list from wherever the user went
   * next and then route them away from there.
   */
  const leaving = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    leaving.current = controller;
    return () => {
      controller.abort();
    };
  }, []);

  /**
   * The answers, the step and the start date are mirrored to the stored draft,
   * tagged with the account the cookie names, but only while an answer or the
   * start date differs from what is saved. Moving between steps alone stores
   * nothing, and changing an answer back to the saved one removes the draft.
   */
  const watched = useWatch({ control: form.control });
  useEffect(() => {
    if (!draftRead || savedRef.current) return;
    const changed =
      answersFingerprint(form.getValues()) !== basis || startsOn !== today;
    if (changed)
      writeOnboardingDraft({ step, startsOn, basis, values: form.getValues() });
    else clearOnboardingDraft();
  }, [form, watched, step, startsOn, today, basis, draftRead]);

  // Move focus to the step heading and scroll to the top on every step change.
  useEffect(() => {
    if (previousStepRef.current === step) return;
    previousStepRef.current = step;
    window.scrollTo(0, 0);
    stepHeadingRef.current?.focus({ preventScroll: true });
  }, [step]);

  const generate = useGenerateFirstCycle();

  /**
   * Where a saved profile lands the user.
   *
   * Answering the questions is the whole input a first cycle needs, so someone
   * who has no cycle yet gets one written and opens on it to review
   * (docs/AI_SAFETY.md: a generated plan is a proposal, not a schedule). Anyone
   * who already has cycles came here to change their answers, not to be handed
   * another plan, so they go to today as before — and their answer to "when
   * should it start" describes a cycle that is not being generated, so it is
   * not sent.
   */
  async function landAfterSaving(opensOn: string): Promise<void> {
    setSlow(false);
    setRecovering(false);

    const { cycles } = await fetchJson<{ cycles: unknown[] }>("/api/cycles");

    if (cycles.length > 0) {
      router.push("/today");
      return;
    }

    let cycleId: string;
    try {
      // The recovery below reads the list back with its own screen, so the
      // hook's read-back stays off.
      cycleId = (await generate.mutateAsync({ startsOn: opensOn, readBack: false }))
        .cycleId;
    } catch (error) {
      // A proxy that gave up waiting answered before the server did, and the
      // server is most likely still writing. Reporting now would send the user
      // off to plan by hand a minute before their plan appears, so the list
      // is read back first and the failure stands only if it stays empty.
      if (!mayHaveLandedAnyway(error)) throw error;

      setRecovering(true);
      const written = await awaitWrittenCycle(pace, leaving.current?.signal);
      if (leaving.current?.signal.aborted) return;
      if (written === null) throw error;
      // The generate hook's own success path did this; a plan found by reading
      // it back needs the same, or the plan list opens stale.
      void queryClient.invalidateQueries({ queryKey: cycleKeys.all });
      cycleId = written;
    }

    if (leaving.current?.signal.aborted) return;
    router.push(`/plan/${cycleId}`);
  }

  const land = useMutation<void, Error, string>({ mutationFn: landAfterSaving });

  useEffect(() => {
    if (!land.isPending) return;
    const timer = setTimeout(() => {
      setSlow(true);
    }, pace.slowAfterMs);
    return () => {
      clearTimeout(timer);
    };
  }, [land.isPending, pace.slowAfterMs]);

  const mood: PlanWaitingMood = recovering ? "recovering" : slow ? "slow" : "writing";

  const save = useMutation({
    mutationFn: (input: Onboarding) =>
      fetchJson<{ onboardedAt: string }>("/api/onboarding", {
        method: "PUT",
        /**
         * The zone travels with the answers rather than being asked for: the
         * device already knows, and every "what is today" decision in the app
         * reads it. A device that will not say leaves the field off, and the
         * deployment default registration wrote stands. Settings can correct it.
         */
        body: JSON.stringify({ ...input, timezone: deviceTimeZone() ?? undefined }),
      }),
    onSuccess: (_saved, submitted) => {
      // The answers are on the server now; a stored copy would only go stale.
      savedRef.current = true;
      clearOnboardingDraft();
      /**
       * Prime the status key rather than only invalidating it.
       *
       * `/today` gates its redirect on this exact query, and an invalidation
       * leaves the stale answer in the cache until the refetch lands — so the
       * screen we are about to push to would read "not onboarded", bounce
       * straight back here, and the user would be stuck in a loop between two
       * screens that each think the other is where they belong.
       */
      queryClient.setQueryData(onboardingKeys.status(), {
        onboarded: true,
        unitSystem: submitted.unitSystem,
      });
      // The full read really is stale — this form is what changed it.
      void queryClient.invalidateQueries({ queryKey: onboardingKeys.state() });
      /**
       * So is the Settings read. The app layout's appearance sync holds it
       * with no stale time, fetched before these answers existed, so Settings
       * would otherwise open with the goal and height blank — and a save from
       * that form would write the blanks back over what was just answered.
       */
      void queryClient.invalidateQueries({ queryKey: settingsKeys.preferences() });
    },
  });

  const busy = save.isPending || land.isPending;
  const last = STEPS.length - 1;

  function advanceFromStep(): void {
    setRefused(false);
    setStep(editing ? last : step + 1);
    setEditing(false);
  }

  function confirmBodyweightOnly(): void {
    const hasBodyweightInCatalog = catalogs.equipment.some(
      (item) => item.slug === "bodyweight",
    );
    openSheet(
      (close) => (
        <div className="grid gap-4" data-testid="bodyweight-confirm-dialog">
          <div>
            <h3>Plan with bodyweight exercises only?</h3>
            <p className="text-[length:var(--nx-fs-secondary)] leading-normal text-nx-muted">
              You have not chosen any equipment. Pick the gear you can reach, or
              continue with bodyweight exercises only.
            </p>
          </div>
          <div className="grid gap-2">
            <Button
              variant="primary"
              className="w-full"
              onClick={close}
              data-autofocus
              data-testid="bodyweight-confirm-choose"
            >
              Choose equipment
            </Button>
            <Button
              variant="ghost"
              className="w-full"
              onClick={() => {
                if (hasBodyweightInCatalog) {
                  form.setValue("equipmentSlugs", ["bodyweight"], {
                    shouldValidate: false,
                  });
                }
                close();
                advanceFromStep();
              }}
              data-testid="bodyweight-confirm-continue"
            >
              Bodyweight only
            </Button>
          </div>
        </div>
      ),
      { kind: "center", title: "Plan with bodyweight exercises only?" },
    );
  }

  async function goNext(): Promise<void> {
    if (!(await form.trigger(STEPS[step]!.fields))) {
      setRefused(true);
      return;
    }

    if (step === 2 && (form.getValues("equipmentSlugs") ?? []).length === 0) {
      confirmBodyweightOnly();
      return;
    }

    advanceFromStep();
  }

  function goBack(): void {
    // The errors `trigger` wrote would otherwise sit on the step until its next
    // Continue, since `shouldValidate` is off again while nothing is refused.
    form.clearErrors(STEPS[step]!.fields);
    setRefused(false);
    setEditing(false);
    setStep(step - 1);
  }

  function jumpToStep(target: number): void {
    if (target === step) return;
    form.clearErrors(STEPS[step]!.fields);
    setRefused(false);
    setEditing(false);
    setStep(target);
  }

  async function retryPlanning(): Promise<void> {
    if (sending.current || isSettingsEdit) return;

    const issue = startDateIssue(startsOn, today);
    setStartsOnIssue(issue);
    if (issue !== null) return;

    sending.current = true;
    try {
      await land.mutateAsync(startsOn);
    } catch {
      // Error surfaces through `land.error`.
    } finally {
      sending.current = false;
    }
  }

  function onInvalid(fieldErrors: FieldErrors<OnboardingInput>): void {
    const errorStep = STEPS.findIndex((entry) =>
      entry.fields.some((field) => field in fieldErrors),
    );
    if (errorStep !== -1 && errorStep !== step) {
      setRefused(true);
      setEditing(false);
      setStep(errorStep);
    }
  }

  async function submit(values: Onboarding): Promise<void> {
    /*
     * One press, one write. `busy` disables the button, but only from the
     * render that follows the press, and validation sits between the two —
     * a gap a second press fits through. The ref closes it synchronously.
     */
    if (sending.current) return;

    // Re-checked here because a typed date bypasses the field's min and max in
    // several browsers, and because the server refuses the same date anyway.
    // Editing setup from Settings generates nothing, so it has no date.
    if (!isSettingsEdit) {
      const issue = startDateIssue(startsOn, today);
      setStartsOnIssue(issue);
      if (issue !== null) return;
    }

    sending.current = true;
    try {
      await save.mutateAsync(values);
      // Editing setup leaves every plan as it is: the answers are saved and
      // the lifter goes back to where they came from.
      if (isSettingsEdit) {
        if (leaving.current?.signal.aborted) return;
        router.push("/settings");
        return;
      }
      // Landing is its own mutation so that its slower, failable half reports
      // separately: the profile is already saved and must not read as lost.
      await land.mutateAsync(startsOn);
    } catch {
      // Both mutations carry their own error below; catching here only stops
      // the rejection escaping as an unhandled one.
    } finally {
      sending.current = false;
    }
  }

  /** Back to a finished step from the read-back, quiet like any other move. */
  function editStep(target: number): void {
    form.clearErrors(STEPS[step]!.fields);
    setRefused(false);
    setEditing(true);
    setStep(target);
  }

  const back = (
    <Button key="back" disabled={busy} onClick={goBack} data-testid="onboarding-back">
      Back
    </Button>
  );

  const saveFailed = save.isError && !isStaleAccountError(save.error);
  const landFailed = land.isError && !isStaleAccountError(land.error);
  const errors = (
    <>
      {saveFailed ? (
        <p
          className="nx-box-text"
          data-tone="error"
          role="alert"
          data-testid="submit-error"
        >
          {save.error.message}
        </p>
      ) : null}

      {landFailed ? (
        <div
          className="nx-box-text nx-planning-error"
          data-tone="error"
          role="alert"
          data-testid="planning-error"
        >
          <p>{planningFailureText(land.error)} Your answers are saved.</p>
          <div className="nx-planning-error-actions">
            <Button
              type="button"
              // Plain: the box already ends in one primary button, and Retry
              // sits above it.
              size="sm"
              disabled={busy}
              onClick={() => void retryPlanning()}
              data-testid="retry-planning"
            >
              Retry
            </Button>
            <span>
              Or{" "}
              <Link className="nx-textlink" href="/plan/new">
                plan manually
              </Link>{" "}
              instead.
            </span>
          </div>
        </div>
      ) : null}
    </>
  );

  const currentStepTitle = isSettingsEdit
    ? STEPS[step]!.settingsTitle
    : STEPS[step]!.title;

  return (
    <main className="nx-page">
      <header className="nx-pagehdr">
        <div>
          <h1>
            {state.onboardedAt === null && !isSettingsEdit
              ? "Set up CycleFit"
              : "Your training setup"}
          </h1>
          {isSettingsEdit ? (
            <p className="nx-pagehdr-sub" data-testid="setup-edit-notice">
              Your current plan stays as it is. New plans use this setup.{" "}
              <Link className="nx-textlink" href="/settings">
                Back to Settings
              </Link>
              .
            </p>
          ) : (
            <p className="nx-pagehdr-sub">
              Enough to plan a cycle around you. You can change any of it later in{" "}
              <Link className="nx-textlink" href="/settings">
                Settings
              </Link>
              .
            </p>
          )}
        </div>
      </header>

      {land.isPending ? null : isSettingsEdit ? (
        <div className="nx-setup-edit-head">
          <nav
            aria-label="Training setup sections"
            className="nx-setup-sections"
            data-testid="setup-section-list"
          >
            {STEPS.map((entry, index) => (
              <button
                key={entry.settingsTitle}
                type="button"
                className="nx-setup-section-btn"
                aria-current={index === step ? "step" : undefined}
                onClick={() => jumpToStep(index)}
                data-testid={`setup-section-${String(index)}`}
              >
                {entry.settingsTitle}
              </button>
            ))}
          </nav>
          <h2
            ref={stepHeadingRef}
            tabIndex={-1}
            className="nx-setup-step-heading"
            data-testid="onboarding-step"
          >
            {currentStepTitle}
          </h2>
        </div>
      ) : (
        <div className="nx-setup-prog">
          <ol aria-hidden="true">
            {STEPS.map((entry, index) => (
              <li
                key={entry.title}
                data-state={index < step ? "done" : index === step ? "now" : "todo"}
              />
            ))}
          </ol>
          <h2 ref={stepHeadingRef} tabIndex={-1} data-testid="onboarding-step">
            Step {step + 1} of {STEPS.length} · {currentStepTitle}
          </h2>
        </div>
      )}

      {/*
        While the plan is being written the form's last step gives way to the
        waiting screen, but stays mounted underneath: the answers on it are
        what a failure hands back, and its submit guard is what keeps a stray
        Enter from starting a second generation.
      */}
      <form
        noValidate
        // One column that never grows past the page: a row wider than a 320px
        // phone squeezes inside it instead of pushing the footer off screen.
        className="grid grid-cols-1 gap-4"
        data-testid="onboarding-form"
        aria-busy={land.isPending}
        onKeyDown={(event) => {
          /*
           * Enter in a text field means Continue on the steps before the last.
           * Left alone it would mean nothing at all: those steps carry no
           * submit button, and a browser ignores the key in a form that has
           * several fields and no submit button.
           */
          if (event.key !== "Enter" || step >= last) return;
          if (!(event.target instanceof HTMLInputElement)) return;
          event.preventDefault();
          void goNext();
        }}
        onSubmit={(event) => {
          // The last step's button is the form's submit, so Enter there saves —
          // which is what it looks like it should do. Nothing may be written
          // from an earlier step, hence the guard.
          event.preventDefault();
          if (step < last) return;
          void form.handleSubmit(submit, onInvalid)(event);
        }}
      >
        {land.isPending ? <PlanWaiting mood={mood} /> : null}
        {step === 0 ? <AboutYouStep form={form} refused={refused} /> : null}
        {step === 1 ? <YourWeekStep form={form} refused={refused} /> : null}
        {step === 2 ? (
          <EquipmentStep form={form} refused={refused} catalogs={catalogs} />
        ) : null}
        {step === 3 && !land.isPending ? (
          <StartStep
            form={form}
            refused={refused}
            startsOn={startsOn}
            today={today}
            error={startsOnIssue}
            showStartDate={!isSettingsEdit}
            onStartsOnChange={(value) => {
              setStartsOn(value);
              setStartsOnIssue(null);
            }}
          />
        ) : null}

        {/*
          The buttons are keyed because two of them share a slot. Without keys
          React reuses one `<button>` element across the step change and only
          rewrites its attributes — so the element a finger is still on turns
          into the submit button, and the browser, which decides what a click
          did after the handlers have run, submits the form. Pressing Continue
          on the third step would save the profile.
        */}
        {land.isPending ? null : step < last ? (
          <>
            {/*
              A failed save stays in sight on the way back through the steps,
              not only in the answers box it was raised in.
            */}
            {saveFailed || landFailed ? <div className="nx-box">{errors}</div> : null}
            <div className="nx-setup-nav">
              {step > 0 ? back : null}
              <Button
                key="next"
                variant="primary"
                onClick={() => void goNext()}
                data-testid="onboarding-next"
              >
                Continue
              </Button>
            </div>
          </>
        ) : (
          <SetupAnswers form={form} onEdit={editStep}>
            {errors}
            <div className="nx-setup-nav">
              {back}
              <Button
                key="save"
                variant="primary"
                type="submit"
                disabled={busy}
                data-testid="save-onboarding"
              >
                {save.isPending
                  ? "Saving…"
                  : isSettingsEdit
                    ? "Save training setup"
                    : "Generate my plan"}
              </Button>
            </div>
          </SetupAnswers>
        )}
      </form>
    </main>
  );
}

/**
 * The last step's merge box: every finished step read back as a done check
 * with its answers on one line, and the save beneath them.
 *
 * `Edit` returns to that step; its answers are in the one form, so nothing is
 * lost on the way there and Continue brings the person back here.
 */
function SetupAnswers({
  form,
  onEdit,
  children,
}: {
  form: UseFormReturn<OnboardingInput, unknown, Onboarding>;
  onEdit: (step: number) => void;
  children: React.ReactNode;
}) {
  const answers = useWatch({ control: form.control }) as Partial<OnboardingInput>;
  const keptOut = keptOutPatternLabels(answers);
  const notes = restrictionNoteTexts(answers);
  const equipmentLine =
    keptOut.length === 0 && notes.length === 0
      ? `${equipmentChoiceSummary(answers)} · no restrictions`
      : equipmentChoiceSummary(answers);

  const lines = [aboutYouSummary(answers), yourWeekSummary(answers), equipmentLine];

  return (
    <section className="nx-box nx-setup-answers" data-testid="onboarding-answers">
      <h2 className="nx-box-head">Your answers</h2>
      <ul>
        {lines.map((line, index) => (
          <li key={STEPS[index]!.title} className="nx-row">
            <i className="nx-setup-check" aria-hidden="true" />
            <span className="nx-row-main">
              <span className="nx-row-title">{STEPS[index]!.title}</span>
              <span className="nx-row-sub">{line}</span>
              {index === 2 && keptOut.length > 0 ? (
                <span
                  className="nx-row-sub nx-setup-answers-detail"
                  data-testid="answers-kept-out"
                >
                  <strong>Kept out of your plans:</strong> {keptOut.join(", ")}
                </span>
              ) : null}
              {index === 2 && notes.length > 0 ? (
                <span
                  className="nx-row-sub nx-setup-answers-detail"
                  data-testid="answers-notes"
                >
                  <strong>Notes:</strong> {notes.join("; ")}
                </span>
              ) : null}
            </span>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Edit ${STEPS[index]!.title}`}
              onClick={() => onEdit(index)}
              data-testid={`onboarding-edit-${String(index)}`}
            >
              Edit
            </Button>
          </li>
        ))}
      </ul>
      {children}
    </section>
  );
}
