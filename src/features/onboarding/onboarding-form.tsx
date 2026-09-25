/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Settings.jsx, the section-and-row layout with inline
 * segmented controls and steppers, and frontend/src/components/ui.jsx
 * `SelectRow` for the checked option list), licensed AGPL-3.0-or-later; see
 * NOTICE.md. Adapted: the rows are bound to a React Hook Form validated by the
 * onboarding schema and saved with one explicit PUT; the questions, the day
 * chips, the equipment picker and the restrictions are CycleFit's own.
 */
"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";

import { Button } from "@/components/controls";
import { PlanWaiting, type PlanWaitingMood } from "@/features/onboarding/plan-waiting";
import { AboutYouStep } from "@/features/onboarding/steps/about-you-step";
import { EquipmentStep } from "@/features/onboarding/steps/equipment-step";
import { StartStep } from "@/features/onboarding/steps/start-step";
import { YourWeekStep } from "@/features/onboarding/steps/your-week-step";
import {
  awaitWrittenCycle,
  mayHaveLandedAnyway,
  type PollPace,
} from "@/lib/cycles/await-written-cycle";
import { useGenerateFirstCycle } from "@/lib/cycles/generate";
import { startDateIssue } from "@/lib/cycles/start-date";
import { todayLocalDate } from "@/lib/dates/local-date";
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
 * `PUT` fired from the last step, so a half-finished wizard still writes
 * nothing and the write stays idempotent — `PUT` replaces the whole answer.
 * There is no draft store either; a refresh restarts at step one with an empty
 * form, which costs the typing and keeps one source of truth for the answers.
 *
 * Validation runs through `onboardingSchema`, the same module the Route Handler
 * re-validates with (§6). The client copy is a courtesy to the person typing;
 * the server's is the one that counts, and they cannot drift because there is
 * only one.
 *
 * The start date is the one value on screen that is not part of that schema: it
 * describes the cycle generated after the profile is saved, not the profile.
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
    fields: ["effortScale", "availableDays", "workoutsPerWeek", "maxWorkoutMinutes"],
  },
  { title: "Equipment", fields: ["equipmentSlugs", "restrictions"] },
  { title: "Start", fields: ["noveltyPreference"] },
] as const satisfies readonly {
  title: string;
  fields: readonly (keyof OnboardingInput)[];
}[];

export type OnboardingCatalogs = {
  equipment: EquipmentOption[];
  movementPatterns: { id: string; name: string; slug: string }[];
};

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

export function OnboardingForm({
  state,
  catalogs,
  pace = WAITING_PACE,
}: {
  state: OnboardingState;
  catalogs: OnboardingCatalogs;
  pace?: WaitingPace;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();

  const today = todayLocalDate();

  const form = useForm<OnboardingInput, unknown, Onboarding>({
    resolver: zodResolver(onboardingSchema),
    // Seeded from what was saved last time so re-opening onboarding edits the
    // existing answers. A blank form here would submit blanks over them.
    defaultValues: {
      unitSystem: state.unitSystem,
      effortScale: state.effortScale,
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
      equipmentSlugs: state.equipmentSlugs,
      restrictions: state.restrictions.map((restriction) => ({
        description: restriction.description,
        ...(restriction.movementPatternSlug === null
          ? {}
          : { movementPatternSlug: restriction.movementPatternSlug }),
      })),
    },
  });

  const [step, setStep] = useState(0);
  /**
   * Errors stay quiet until a step has been refused once, and that step then
   * validates as you type. Cleared on every move so the next step starts quiet.
   */
  const [refused, setRefused] = useState(false);
  const [startsOn, setStartsOn] = useState(today);
  const [startsOnIssue, setStartsOnIssue] = useState<string | null>(null);
  const sending = useRef(false);
  /**
   * What the waiting screen says. `slow` flips after `pace.slowAfterMs` of one
   * wait; `recovering` while the cycle list is being read back after the
   * connection dropped the generate call. Both are reset when a wait starts.
   */
  const [slow, setSlow] = useState(false);
  const [recovering, setRecovering] = useState(false);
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
      cycleId = (await generate.mutateAsync({ startsOn: opensOn })).cycleId;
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

  async function goNext(): Promise<void> {
    if (!(await form.trigger(STEPS[step]!.fields))) {
      setRefused(true);
      return;
    }
    setRefused(false);
    setStep(step + 1);
  }

  function goBack(): void {
    // The errors `trigger` wrote would otherwise sit on the step until its next
    // Continue, since `shouldValidate` is off again while nothing is refused.
    form.clearErrors(STEPS[step]!.fields);
    setRefused(false);
    setStep(step - 1);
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
    const issue = startDateIssue(startsOn, today);
    setStartsOnIssue(issue);
    if (issue !== null) return;

    sending.current = true;
    try {
      await save.mutateAsync(values);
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

  return (
    <main className="page">
      <div className="hdr">
        <div>
          <h1>
            {state.onboardedAt === null ? "Set up CycleFit" : "Your training setup"}
          </h1>
          <div className="sub">
            Enough to plan a cycle around you. You can change any of it later in{" "}
            <Link href="/settings">Settings</Link>.
          </div>
        </div>
      </div>

      <div className="wprog">
        <i style={{ width: `${String(((step + 1) / STEPS.length) * 100)}%` }} />
      </div>
      {land.isPending ? null : (
        <p className="muted small" data-testid="onboarding-step">
          Step {step + 1} of {STEPS.length} · {STEPS[step]!.title}
        </p>
      )}

      {/*
        While the plan is being written the form's last step gives way to the
        waiting screen, but stays mounted underneath: the answers on it are
        what a failure hands back, and its submit guard is what keeps a stray
        Enter from starting a second generation.
      */}
      <form
        noValidate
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
          void form.handleSubmit(submit)(event);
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
            onStartsOnChange={(value) => {
              setStartsOn(value);
              setStartsOnIssue(null);
            }}
          />
        ) : null}

        {save.isError && !isStaleAccountError(save.error) ? (
          <p className="small err" role="alert" data-testid="submit-error">
            {save.error.message}
          </p>
        ) : null}

        {land.isError && !isStaleAccountError(land.error) ? (
          <p className="small err" role="alert" data-testid="planning-error">
            {land.error.message} Your answers are saved. Try again, or{" "}
            <Link href="/plan/new">plan manually</Link> instead.
          </p>
        ) : null}

        {/*
          The three buttons are keyed because two of them share a slot. Without
          keys React reuses one `<button>` element across the step change and
          only rewrites its attributes — so the element a finger is still on
          turns into the submit button, and the browser, which decides what a
          click did after the handlers have run, submits the form. Pressing
          Continue on the third step would save the profile.
        */}
        {land.isPending ? null : (
          <div className="wiznav">
            {step > 0 ? (
              <Button
                key="back"
                disabled={busy}
                onClick={goBack}
                data-testid="onboarding-back"
              >
                Back
              </Button>
            ) : null}
            {step < last ? (
              <Button
                key="next"
                variant="primary"
                onClick={() => void goNext()}
                data-testid="onboarding-next"
              >
                Continue
              </Button>
            ) : (
              <Button
                key="save"
                variant="primary"
                type="submit"
                disabled={busy}
                data-testid="save-onboarding"
              >
                {save.isPending ? "Saving…" : "Generate my plan"}
              </Button>
            )}
          </div>
        )}
      </form>
    </main>
  );
}
