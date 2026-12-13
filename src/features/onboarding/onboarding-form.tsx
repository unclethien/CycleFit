"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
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
  clearOnboardingDraft,
  readOnboardingDraft,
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
 * sign-out or account change.
 *
 * When a lifter who already has a running or draft plan arrives from Settings
 * (`mode === "settings"`), steps can be opened in any order, the start-date
 * card is hidden, and saving returns to Settings without generating a plan.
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

export type WaitingPace = PollPace & { slowAfterMs: number };

export const WAITING_PACE: WaitingPace = {
  slowAfterMs: 30_000,
  attempts: 24,
  intervalMs: 5_000,
};

function asSentence(message: string): string {
  const text = message.trim();
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

const GENERIC_HTTP_FAILURE = /^Request failed \(\d+\)$/;

/**
 * Turns a low-level transport or gateway error into a plain sentence while
 * keeping specific server validation messages intact.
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

export function OnboardingForm({
  state,
  catalogs,
  pace = WAITING_PACE,
  mode = "first-run",
}: {
  state: OnboardingState;
  catalogs: OnboardingCatalogs;
  pace?: WaitingPace;
  mode?: OnboardingMode;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const isSettingsEdit = mode === "settings";

  const today = todayLocalDate();

  const form = useForm<OnboardingInput, unknown, Onboarding>({
    resolver: zodResolver(onboardingSchema),
    // Seeded from what was saved last time so re-opening onboarding edits the
    // existing answers. A blank form here would submit blanks over them.
    defaultValues: defaultValuesFor(state, today),
  });

  const [step, setStep] = useState(0);
  const [draftRevision, setDraftRevision] = useState(0);
  const [refused, setRefused] = useState(false);
  const [editing, setEditing] = useState(false);
  const [startsOn, setStartsOn] = useState(today);
  const [startsOnIssue, setStartsOnIssue] = useState<string | null>(null);
  const sending = useRef(false);
  const [slow, setSlow] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const stepHeadingRef = useRef<HTMLHeadingElement>(null);
  const previousStepRef = useRef(0);
  const draftReadyRef = useRef(false);
  const draftTouchedRef = useRef(false);
  const stepRef = useRef(0);
  const startsOnRef = useRef(today);

  stepRef.current = step;
  startsOnRef.current = startsOn;

  const leaving = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    leaving.current = controller;
    return () => {
      controller.abort();
    };
  }, []);

  // Restore any account-matched draft from sessionStorage after hydration so
  // refreshing mid-wizard keeps the lifter's answers without hydration drift.
  useEffect(() => {
    const draft = readOnboardingDraft();
    if (draft !== null) {
      form.reset({
        ...defaultValuesFor(state, today),
        ...draft.values,
      } as OnboardingInput);
      previousStepRef.current = draft.step;
      setStep(draft.step);
      if (draft.startsOn !== undefined) {
        setStartsOn(draft.startsOn);
      }
      setDraftRevision((revision) => revision + 1);
      draftTouchedRef.current = true;
    }
    draftReadyRef.current = true;
    // Run once on mount for the initial server state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist changes to sessionStorage tagged with the active account cookie.
  useEffect(() => {
    const subscription = form.watch(() => {
      if (!draftReadyRef.current) return;
      draftTouchedRef.current = true;
      writeOnboardingDraft({
        step: stepRef.current,
        startsOn: startsOnRef.current,
        values: form.getValues(),
      });
    });
    return () => {
      subscription.unsubscribe();
    };
  }, [form]);

  useEffect(() => {
    if (!draftReadyRef.current) return;
    if (!draftTouchedRef.current && step === 0 && startsOn === today) return;
    draftTouchedRef.current = true;
    writeOnboardingDraft({
      step,
      startsOn,
      values: form.getValues(),
    });
  }, [form, step, startsOn, today]);

  // Move focus to the step heading and scroll to the top on every step change.
  useEffect(() => {
    if (previousStepRef.current === step) return;
    previousStepRef.current = step;
    window.scrollTo(0, 0);
    stepHeadingRef.current?.focus({ preventScroll: true });
  }, [step]);

  const generate = useGenerateFirstCycle();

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
      cycleId = (await generate.mutateAsync({ startsOn: opensOn, readBack: false }))
        .cycleId;
    } catch (error) {
      if (!mayHaveLandedAnyway(error)) throw error;

      setRecovering(true);
      const written = await awaitWrittenCycle(pace, leaving.current?.signal);
      if (leaving.current?.signal.aborted) return;
      if (written === null) throw error;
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
        body: JSON.stringify({ ...input, timezone: deviceTimeZone() ?? undefined }),
      }),
    onSuccess: (_saved, submitted) => {
      clearOnboardingDraft();
      draftTouchedRef.current = false;
      queryClient.setQueryData(onboardingKeys.status(), {
        onboarded: true,
        unitSystem: submitted.unitSystem,
      });
      void queryClient.invalidateQueries({ queryKey: onboardingKeys.state() });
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
            <p className="text-[15px] leading-normal text-nx-muted">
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
    if (sending.current) return;

    if (!isSettingsEdit) {
      const issue = startDateIssue(startsOn, today);
      setStartsOnIssue(issue);
      if (issue !== null) return;
    }

    sending.current = true;
    try {
      await save.mutateAsync(values);
      if (isSettingsEdit) {
        if (leaving.current?.signal.aborted) return;
        router.push("/settings");
        return;
      }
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
              variant="primary"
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

      <form
        noValidate
        className="grid grid-cols-1 gap-4"
        data-testid="onboarding-form"
        aria-busy={land.isPending}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || step >= last) return;
          if (!(event.target instanceof HTMLInputElement)) return;
          event.preventDefault();
          void goNext();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (step < last) return;
          void form.handleSubmit(submit, onInvalid)(event);
        }}
      >
        {land.isPending ? <PlanWaiting mood={mood} /> : null}
        {step === 0 ? (
          <AboutYouStep form={form} refused={refused} draftRevision={draftRevision} />
        ) : null}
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

        {land.isPending ? null : step < last ? (
          <>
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
