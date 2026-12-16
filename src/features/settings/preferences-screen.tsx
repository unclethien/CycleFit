"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import { useForm, useWatch } from "react-hook-form";

import {
  Button,
  FieldError,
  Row,
  Section,
  SelectRow,
  Segmented,
  Stepper,
  Switch,
  TextArea,
  TextField,
} from "@/components/nx";
import { withCoachDefaults } from "@/lib/coach/preferences";
import { confirmSignOut } from "@/features/auth/confirm-sign-out";
import { useUnsavedGuard } from "@/features/cycles/use-unsaved-guard";
import { EquipmentPicker } from "@/features/onboarding/equipment-picker";
import { HeightFields } from "@/features/onboarding/height-fields";
import { TrainingScheduleFields } from "@/features/onboarding/training-schedule-fields";
import { openAccountNameSheet } from "@/features/settings/account-name-sheet";
import { AppearanceSection } from "@/features/settings/appearance-section";
import { ExportHistorySection } from "@/features/settings/export-history-section";
import { openLicenceSheet } from "@/features/settings/licence-sheet";
import { openInstallHelpSheet } from "@/features/pwa/install-help-sheet";
import { NotificationsSection } from "@/features/settings/notifications-section";
import { RestCueRow } from "@/features/settings/rest-cue-row";
import { applyAppearance } from "@/features/ui/theme";
import { activeAccount, isAccountCurrent } from "@/lib/auth/active-account";
import {
  TRAINING_EXPERIENCE_LABELS,
  UNIT_SYSTEM_LABELS,
} from "@/lib/onboarding/labels";
import {
  MAX_GOAL_LENGTH,
  TRAINING_EXPERIENCES,
  UNIT_SYSTEMS,
} from "@/lib/onboarding/profile";
import { listTimeZones } from "@/lib/profile/timezone";
import { fetchJson } from "@/lib/query/fetch-json";
import { onboardingKeys, settingsKeys, workoutKeys } from "@/lib/query/keys";
import {
  MAX_REST_SECONDS,
  MIN_REST_SECONDS,
  preferencesSchema,
  type Preferences,
  type PreferencesInput,
} from "@/lib/settings/preferences";
import type { EquipmentOption } from "@/server/repositories/taxonomy";

/**
 * `/settings` — the logger's preferences and the equipment set.
 *
 * Closes the promise onboarding makes ("you can change any of it later").
 * Online and DB-authoritative like `/settings/security`: the form seeds itself
 * from one read and replaces everything with one PUT, and the logger picks the
 * change up on its next snapshot read rather than through any write to the
 * snapshot itself (OFFLINE_SYNC.md §2). Saving stays explicit — a Save button,
 * not autosave — so a half-changed screen never reaches the server.
 */

type PreferencesPayload = { preferences: Preferences; equipment: EquipmentOption[] };

const UNIT_OPTIONS = UNIT_SYSTEMS.map((unit) => ({
  value: unit,
  label: unit === "metric" ? "kg" : "lb",
}));

const EXPERIENCE_OPTIONS = TRAINING_EXPERIENCES.map((level) => ({
  value: level,
  label: TRAINING_EXPERIENCE_LABELS[level].label,
  subtitle: TRAINING_EXPERIENCE_LABELS[level].description,
}));

const COACH_PERSONALITY_OPTIONS = [
  {
    value: "supportive",
    label: "Supportive",
    subtitle: "Warm encouragement without pressure.",
  },
  { value: "calm", label: "Calm", subtitle: "Steady, reassuring guidance." },
  { value: "energetic", label: "Energetic", subtitle: "Upbeat and motivating." },
  { value: "direct", label: "Direct", subtitle: "Clear, practical next steps." },
] as const;

const COACH_LENGTH_OPTIONS = [
  { value: "concise", label: "Concise" },
  { value: "detailed", label: "Detailed" },
] as const;

/** How the account signs in, read by the page on the server. */
export type SignInMethods = { hasPassword: boolean; passkeys: number };

/**
 * The account row's line about signing in, from the account's real methods.
 * Null when the page could not read them: the row then says nothing it cannot
 * stand behind. The server refuses to remove an account's last method, so the
 * bare fallback is otherwise there for safety, not for a state it expects.
 */
function describeSignIn(methods: SignInMethods | null): string {
  if (methods === null) return "Tap to rename";
  const { hasPassword, passkeys } = methods;
  const keys = passkeys === 1 ? "a passkey" : `${passkeys} passkeys`;
  if (hasPassword && passkeys > 0)
    return `Signs in with a password and ${keys} · tap to rename`;
  if (hasPassword) return "Signs in with a password · tap to rename";
  if (passkeys > 0) return `Signs in with ${keys} · tap to rename`;
  return "Tap to rename";
}

/** The rest stepper moves in quarter minutes; the field still takes any second. */
const REST_STEP_SECONDS = 15;

export function PreferencesScreen({
  displayName,
  version,
  notice,
  pushEnabled = false,
  aiEnabled = false,
  signIn,
}: {
  displayName: string;
  /** Null when the page could not read them. */
  signIn: SignInMethods | null;
  version: string;
  /** NOTICE.md as read by the route; null when the file is not shipped. */
  notice: string | null;
  /**
   * `ENABLE_PUSH`, passed down by the page. Defaults to off so a deployment
   * without push renders no notification section at all — the section's own
   * capability checks are about the browser, not about the deployment, and
   * asking the browser first would show a switch nothing can honour.
   */
  pushEnabled?: boolean;
  /** `ENABLE_AI`, passed down by the page: the export note names coach
   * conversations only where there is a coach. */
  aiEnabled?: boolean;
}) {
  const router = useRouter();
  /** The form's leave guard lets go for a sign-out, which has its own question. */
  const releaseGuardRef = useRef<(() => () => void) | null>(null);
  const query = useQuery({
    queryKey: settingsKeys.preferences(),
    queryFn: () => fetchJson<PreferencesPayload>("/api/settings/preferences"),
  });

  return (
    <main className="nx-page">
      <header className="nx-pagehdr">
        <div>
          <h1>Settings</h1>
          <p className="nx-pagehdr-sub">
            Manage your training setup and workout preferences.
          </p>
        </div>
      </header>

      <div className="grid gap-4">
        <Section title="Account">
          <Row
            icon="personCircle"
            title={displayName}
            subtitle={describeSignIn(signIn)}
            accessory="chevron"
            onClick={() => openAccountNameSheet(displayName)}
            testId="account-name"
          />
          <Row
            icon="key"
            title="Sign-in and security"
            href="/settings/security"
            accessory="chevron"
            testId="security-link"
          />
          <Row
            icon="signOut"
            title="Sign out"
            danger
            onClick={() =>
              confirmSignOut(
                router,
                () => releaseGuardRef.current?.() ?? (() => undefined),
              )
            }
            testId="sign-out"
          />
        </Section>

        {query.isPending ? (
          <p className="nx-boxnote">Loading…</p>
        ) : query.isError ? (
          <p
            role="alert"
            className="nx-boxnote"
            data-tone="error"
            data-testid="preferences-load-error"
          >
            {query.error.message}
          </p>
        ) : (
          <PreferencesForm
            releaseGuardRef={releaseGuardRef}
            initial={query.data.preferences}
            equipment={query.data.equipment}
          />
        )}

        {/*
        Outside the form on purpose: consent saves the moment a switch moves,
        because a notification setting the user believes they turned off must
        not be waiting on a Save button they never pressed.
      */}
        {pushEnabled ? <NotificationsSection /> : null}

        {/*
          Outside the form, like the sections above: a download changes nothing
          the Save button covers, and it must work while the preferences read
          is failing, because the history it reads is not the preferences.
        */}
        <ExportHistorySection aiEnabled={aiEnabled} />

        <Section title="About">
          {/*
          Outside the preferences form on purpose, and a sheet rather than a
          link: re-reading the install steps must not discard a half-edited
          Settings page or re-run the post-registration walkthrough.
        */}
          <Row
            icon="download"
            title="How to install CycleFit"
            subtitle="Home Screen install keeps offline workouts safe."
            accessory="chevron"
            onClick={openInstallHelpSheet}
            testId="install-help-row"
          />
          <Row icon="info" title="Version" value={version} />
          {notice === null ? (
            <Row
              icon="shield"
              title="Licence"
              subtitle="AGPL-3.0-or-later · derived from openGym"
            />
          ) : (
            <Row
              icon="shield"
              title="Licence"
              subtitle="AGPL-3.0-or-later · derived from openGym"
              accessory="chevron"
              onClick={() => openLicenceSheet(notice)}
              testId="licence-row"
            />
          )}
        </Section>
      </div>
    </main>
  );
}

/** Fallback height for the docked save bar when layout cannot be measured. */
const DEFAULT_SAVE_DOCK_HEIGHT_PX = 64;

/**
 * Publishes the docked save bar's height to `html` as `--nx-dock-clearance`
 * while it is visible, so the scrolling root keeps focused fields clear of it.
 */
function useDockClearance(
  active: boolean,
  ref: RefObject<HTMLDivElement | null>,
): void {
  useEffect(() => {
    const root = document.documentElement;
    if (!active) {
      root.style.removeProperty("--nx-dock-clearance");
      return;
    }

    const sync = (): void => {
      const measured = Math.ceil(ref.current?.getBoundingClientRect().height ?? 0);
      const px = measured > 0 ? measured : DEFAULT_SAVE_DOCK_HEIGHT_PX;
      root.style.setProperty("--nx-dock-clearance", `${String(px)}px`);
    };

    sync();

    if (typeof ResizeObserver === "undefined" || !ref.current) {
      return () => {
        root.style.removeProperty("--nx-dock-clearance");
      };
    }

    const observer = new ResizeObserver(sync);
    observer.observe(ref.current);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--nx-dock-clearance");
    };
  }, [active, ref]);
}

/**
 * Mounted only once the read has landed, so `defaultValues` seeds from real
 * answers — a blank form here would save blanks over them.
 */
function PreferencesForm({
  initial,
  equipment,
  releaseGuardRef,
}: {
  /** Where the form puts the way to stop its leave guard asking. */
  releaseGuardRef: RefObject<(() => () => void) | null>;
  initial: Preferences;
  equipment: EquipmentOption[];
}) {
  const queryClient = useQueryClient();
  const dockRef = useRef<HTMLDivElement | null>(null);
  const saveButtonRef = useRef<HTMLButtonElement | null>(null);
  /** Set by a press on the bar that had focus on it; says whether to scroll. */
  const barPress = useRef<{ scroll: boolean } | null>(null);
  const [resetCount, setResetCount] = useState(0);
  const [savedGoal, setSavedGoal] = useState<string | null>(
    initial.primaryGoal ?? null,
  );

  // The stored scale is not part of the form: no screen sets it, so a save
  // never sends it and the stored value stays as it is.
  const { effortScale: _storedScale, ...editable } = initial;

  const form = useForm<PreferencesInput, unknown, Preferences>({
    resolver: zodResolver(preferencesSchema),
    defaultValues: {
      ...editable,
      ...withCoachDefaults(initial),
      // A profile that predates the question has no experience stored; the
      // onboarding form shows the same first level rather than a blank row.
      trainingExperience: initial.trainingExperience ?? "beginner",
      // Always present, even with no goal stored: a default that lacks the key
      // never compares equal to the form again, and Discard could not clean it.
      primaryGoal: initial.primaryGoal,
    },
  });

  const unitSystem = useWatch({ control: form.control, name: "unitSystem" });
  const restSeconds = useWatch({
    control: form.control,
    name: "restTimerDefaultSeconds",
  });
  const wakeLock = useWatch({ control: form.control, name: "wakeLockEnabled" });
  const equipmentSlugs = useWatch({ control: form.control, name: "equipmentSlugs" });
  const availableDays = useWatch({ control: form.control, name: "availableDays" });
  const workoutsPerWeek = useWatch({ control: form.control, name: "workoutsPerWeek" });
  const theme = useWatch({ control: form.control, name: "theme" });
  const accent = useWatch({ control: form.control, name: "accent" });
  const coachPersonality = useWatch({
    control: form.control,
    name: "coachPersonality",
  });
  const coachResponseLength = useWatch({
    control: form.control,
    name: "coachResponseLength",
  });
  const trainingExperience = useWatch({
    control: form.control,
    name: "trainingExperience",
  });
  const timezone = useWatch({ control: form.control, name: "timezone" });
  const heightCm = useWatch({ control: form.control, name: "heightCm" });
  const primaryGoal = useWatch({ control: form.control, name: "primaryGoal" });

  /**
   * Appearance previews as it is picked, without touching the mirror the
   * pre-paint script reads: an unsaved pick must not survive a reload. Leaving
   * the screen puts the last SAVED choice back, so a preview never outlives
   * the form that made it — unless the screen is leaving because the account
   * changed, when the page's colours are the next account's to set, not this
   * one's to restore.
   */
  const saved = useRef({ theme: initial.theme, accent: initial.accent });
  useEffect(() => {
    applyAppearance({ theme, accent });
  }, [theme, accent]);
  useEffect(() => {
    const account = activeAccount();
    return () => {
      if (account === null || isAccountCurrent(account)) applyAppearance(saved.current);
    };
  }, []);

  const save = useMutation({
    // The account the save is for, checked again when it lands: a save the
    // next account's screen did not make must not paint or mirror anything.
    onMutate: () => activeAccount(),
    mutationFn: (input: Preferences) =>
      fetchJson<{ preferences: Preferences }>("/api/settings/preferences", {
        method: "PUT",
        body: JSON.stringify(input),
      }),
    onSuccess: (result, _input, account) => {
      if (account != null && !isAccountCurrent(account)) return;
      queryClient.setQueryData<PreferencesPayload>(settingsKeys.preferences(), (old) =>
        old ? { ...old, preferences: result.preferences } : old,
      );
      saved.current = {
        theme: result.preferences.theme,
        accent: result.preferences.accent,
      };
      setSavedGoal(result.preferences.primaryGoal ?? null);
      applyAppearance(saved.current, { mirrorFor: account?.ownerId ?? null });
      // The logger reads these from the snapshot and `/today` reads the unit
      // from the onboarding status; both are stale the moment this saved.
      void queryClient.invalidateQueries({ queryKey: workoutKeys.snapshots() });
      void queryClient.invalidateQueries({ queryKey: onboardingKeys.all });
    },
  });

  /**
   * Asks before the page is left with changes the server has not been told
   * about, by any way out: a tab, a link, Back or closing the app. The rest cue
   * row is not part of this: it saves on its own the moment it is flipped.
   */
  const release = useUnsavedGuard(form.formState.isDirty, {
    body: "This page has changes that are not saved. If you leave now they are lost.",
  });
  useDockClearance(form.formState.isDirty, dockRef);
  useEffect(() => {
    releaseGuardRef.current = release;
    return () => {
      releaseGuardRef.current = null;
    };
  }, [release, releaseGuardRef]);

  function handleDiscard(): void {
    form.reset();
    save.reset();
    setResetCount((count) => count + 1);
  }

  // The bar leaves the page once nothing is unsaved. When focus was on one of
  // its buttons, focus would fall back to the page with it, so it goes to the
  // form's own Save button, beside the "Saved" note. Only a press from the
  // keyboard scrolls there: after a click the page stays where it is. A press
  // that left focus elsewhere (a tap on a phone) moves nothing.
  const isDirty = form.formState.isDirty;
  useEffect(() => {
    const press = barPress.current;
    if (isDirty || press === null) return;
    barPress.current = null;
    // Someone who has moved on since the press keeps their place.
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    saveButtonRef.current?.focus({ preventScroll: !press.scroll });
  }, [isDirty]);

  function noteBarPress(event: MouseEvent<HTMLButtonElement>): void {
    const focusOnBar = dockRef.current?.contains(document.activeElement) ?? false;
    // A click that a key produced carries no click count.
    barPress.current = focusOnBar ? { scroll: event.detail === 0 } : null;
  }

  // A save the form itself refuses says so at the field, which may be a screen
  // away from the bar that was pressed. Registered fields are focused by the
  // form library; for the rest, go to the first message's own control.
  const formRef = useRef<HTMLFormElement | null>(null);
  const [refusals, setRefusals] = useState(0);
  useEffect(() => {
    if (refusals === 0) return;
    if (document.activeElement?.getAttribute("aria-invalid") === "true") return;
    const message = formRef.current?.querySelector<HTMLElement>(".nx-field-error");
    if (!message) return;
    const control = message.id
      ? formRef.current?.querySelector<HTMLElement>(
          `[aria-describedby~="${message.id}"]`,
        )
      : null;
    if (control) control.focus();
    else if (typeof message.scrollIntoView === "function") {
      message.scrollIntoView({ block: "center" });
    }
  }, [refusals]);

  // Custom controls write through `setValue`; the native coach-name input
  // uses `register`. Dirtying keeps the form honest about changes.
  const write = { shouldDirty: true, shouldValidate: form.formState.isSubmitted };
  const restError = form.formState.errors.restTimerDefaultSeconds?.message;
  const coachNameError = form.formState.errors.coachName?.message;
  const goalError = form.formState.errors.primaryGoal?.message;
  const heightError = form.formState.errors.heightCm?.message;

  /**
   * Every zone `Intl` knows, with the stored one guaranteed present — an alias
   * the canonical list omits must still show as the current value rather than
   * as a blank row on the screen that edits it.
   */
  const timezoneOptions = listTimeZones(timezone).map((id) => ({
    value: id,
    label: id,
  }));

  return (
    <form
      ref={formRef}
      noValidate
      className="grid gap-4"
      data-testid="preferences-form"
      onSubmit={(event) => {
        // The bar's buttons stay focusable while a save is in flight, so a
        // second press has to be turned away here.
        if (save.isPending) {
          event.preventDefault();
          return;
        }
        // The `.catch` discards the rejection at this call site only; the
        // mutation's own isError/error still drive the message below.
        void form.handleSubmit(
          async (values) => {
            // What is on screen as the request leaves: once it is saved this is
            // the baseline the page is clean against, and anything typed while it
            // was in flight stays a change.
            const sent = form.getValues();
            try {
              await save.mutateAsync(values);
            } catch {
              // Said by `save.isError` below; the changes are still unsaved, and
              // the bar that was pressed is still there to hold focus.
              barPress.current = null;
              return;
            }
            form.reset(sent, { keepValues: true, keepIsSubmitted: true });
          },
          () => {
            barPress.current = null;
            setRefusals((count) => count + 1);
          },
        )(event);
      }}
    >
      <Section
        title="Profile"
        footer={
          heightError ? (
            <FieldError id="height-error" message={heightError} testId="height-error" />
          ) : (
            "What the planner builds around. Your time zone decides which day is today for your plan; leave your height blank to keep what is stored."
          )
        }
      >
        <div className="nx-row-stack">
          <label htmlFor="primary-goal">Training for</label>
          <TextArea
            id="primary-goal"
            rows={2}
            maxLength={MAX_GOAL_LENGTH}
            autoComplete="off"
            placeholder="e.g. Squat 405"
            aria-invalid={Boolean(goalError)}
            aria-describedby={
              goalError ? "goal-error primary-goal-note" : "primary-goal-note"
            }
            data-testid="preferences-goal"
            {...form.register("primaryGoal", {
              // Blank means "leave it alone", which is what omitting an
              // optional field means to the Route Handler. Sending "" instead
              // would fail validation and block every other change on the
              // screen for a profile that never answered the question.
              setValueAs: (value: unknown) =>
                typeof value === "string" && value.trim() === "" ? undefined : value,
            })}
          />
          <FieldError id="goal-error" message={goalError} testId="goal-error" />
          <span
            id="primary-goal-note"
            className="nx-form-note"
            data-testid="primary-goal-note"
          >
            {savedGoal !== null
              ? primaryGoal === undefined || primaryGoal.trim() === ""
                ? `Leaving this blank keeps your saved goal (“${savedGoal}”). Type a new goal to replace it.`
                : "Clearing this field keeps your saved goal. Type a new goal to replace it."
              : "Optional. Tell the planner what you are working towards."}
          </span>
        </div>
        <SelectRow
          title="Experience"
          sheetTitle="How long have you been training?"
          value={trainingExperience ?? "beginner"}
          options={EXPERIENCE_OPTIONS}
          onChange={(value) => form.setValue("trainingExperience", value, write)}
          testId="preferences-experience"
        />
        <Row title="Height">
          {/*
            Remounted when the units change or edits are discarded, so the
            fields are re-seeded from the stored centimetres once rather than
            converted back and forth while someone types.
          */}
          <HeightFields
            key={`${unitSystem}-${String(resetCount)}`}
            testIdPrefix="preferences-height"
            unitSystem={unitSystem}
            heightCm={heightCm}
            invalid={Boolean(heightError)}
            onChange={(cm) => form.setValue("heightCm", cm, write)}
          />
        </Row>
        <SelectRow
          title="Time zone"
          sheetTitle="Time zone"
          value={timezone ?? ""}
          options={timezoneOptions}
          onChange={(value) => form.setValue("timezone", value, write)}
          testId="preferences-timezone"
        />
      </Section>

      <Section
        title="AI coach"
        footer="Save your preferences for upcoming AI coach chat. Personality changes the tone; the same training safety rules always apply."
      >
        <Row title={<label htmlFor="coach-name">Coach name</label>}>
          <TextField
            id="coach-name"
            maxLength={40}
            autoComplete="off"
            aria-invalid={Boolean(coachNameError)}
            aria-describedby={coachNameError ? "coach-name-error" : undefined}
            {...form.register("coachName")}
          />
        </Row>
        <FieldError
          id="coach-name-error"
          message={coachNameError}
          testId="coach-name-error"
        />
        <SelectRow
          title="Personality"
          sheetTitle="Coach personality"
          value={coachPersonality ?? "supportive"}
          options={COACH_PERSONALITY_OPTIONS}
          onChange={(value) => form.setValue("coachPersonality", value, write)}
          testId="coach-personality"
        />
        <Row title="Response length">
          <Segmented
            aria-label="Coach response length"
            value={coachResponseLength ?? "concise"}
            options={COACH_LENGTH_OPTIONS}
            onChange={(value) => form.setValue("coachResponseLength", value, write)}
            testId="coach-response-length"
          />
        </Row>
      </Section>

      <Section
        title="Training"
        footer="Switching units changes the labels, not the numbers you have logged."
      >
        <Row icon="scale" title="Units" subtitle={UNIT_SYSTEM_LABELS[unitSystem]}>
          <Segmented
            aria-label="Units"
            testId="preferences-unit-system"
            options={UNIT_OPTIONS}
            value={unitSystem}
            onChange={(value) => form.setValue("unitSystem", value, write)}
          />
        </Row>
      </Section>

      <section>
        <div className="nx-box">
          <h2 className="nx-box-head">Training schedule</h2>
          {/*
          Always here, not only for a profile that never answered. Onboarding
          promises the answers can be changed later in Settings, and session
          length, variety and restrictions are only editable there — a link that
          disappeared the moment someone finished onboarding took the rest of
          their setup with it.
        */}
          <Row
            icon="calendar"
            title={
              availableDays == null
                ? "Set up your training schedule"
                : "Open training setup"
            }
            subtitle={
              availableDays == null
                ? "Choose your available days in training setup."
                : "Workout length, rest, variety and restrictions live here."
            }
            href="/onboarding?from=settings"
            accessory="chevron"
            testId="training-setup-link"
          />
        </div>
        <p className="nx-box-foot">
          Schedule changes apply to future drafts only. Your active cycles stay
          unchanged.
        </p>
        {/*
          Said rather than silently risked: training setup is its own route, so
          anything typed here and not saved does not travel with it.
        */}
        {form.formState.isDirty ? (
          <p
            className="nx-box-foot"
            data-tone="error"
            data-testid="training-setup-unsaved"
          >
            Save this page first. Unsaved changes here are not carried into training
            setup.
          </p>
        ) : null}
      </section>

      {availableDays == null ? null : (
        <TrainingScheduleFields
          availableDays={availableDays}
          workoutsPerWeek={workoutsPerWeek}
          onDaysChange={(days) => {
            form.setValue("availableDays", days, write);
            if (form.formState.isSubmitted) void form.trigger("workoutsPerWeek");
          }}
          onFrequencyChange={(count) => form.setValue("workoutsPerWeek", count, write)}
          dayError={form.formState.errors.availableDays?.message}
          frequencyError={form.formState.errors.workoutsPerWeek?.message}
          testIdPrefix="preferences-"
        />
      )}

      <Section
        title="During a workout"
        footer={
          restError ? (
            <FieldError message={restError} testId="rest-seconds-error" />
          ) : (
            `Rest defaults to this many seconds (${String(MIN_REST_SECONDS)}–${String(MAX_REST_SECONDS)}) unless an exercise sets its own.`
          )
        }
      >
        <Row icon="timer" title="Rest timer">
          <Stepper
            ariaLabel="Rest timer default, in seconds"
            unit="s"
            step={REST_STEP_SECONDS}
            decimal={false}
            testId="preferences-rest-seconds"
            value={restSeconds}
            onChange={(value) =>
              form.setValue("restTimerDefaultSeconds", value ?? 0, write)
            }
          />
        </Row>
        <Row
          icon="lightbulb"
          title="Keep screen awake"
          subtitle="A convenience for the logger; it never changes what gets logged."
        >
          <Switch
            checked={wakeLock}
            aria-label="Keep screen awake"
            data-testid="preferences-wake-lock"
            onChange={(checked) => form.setValue("wakeLockEnabled", checked, write)}
          />
        </Row>
        <RestCueRow />
      </Section>

      <AppearanceSection
        theme={theme}
        accent={accent}
        onThemeChange={(value) => form.setValue("theme", value, { shouldDirty: true })}
        onAccentChange={(value) =>
          form.setValue("accent", value, { shouldDirty: true })
        }
      />

      <EquipmentPicker
        catalog={equipment}
        selected={equipmentSlugs}
        onChange={(slugs) =>
          form.setValue("equipmentSlugs", slugs, {
            shouldDirty: true,
            shouldValidate: form.formState.isSubmitted,
          })
        }
        error={form.formState.errors.equipmentSlugs?.message}
      />

      {save.isError ? (
        <p
          className="nx-boxnote"
          data-tone="error"
          role="alert"
          data-testid="submit-error"
        >
          {save.error.message}
        </p>
      ) : null}

      {save.isSuccess ? (
        <p className="nx-boxnote" data-testid="preferences-saved">
          Saved. Workout preferences apply the next time the workout screen loads.
          Schedule changes apply to future drafts only; active cycles stay unchanged.
        </p>
      ) : null}

      <Button
        variant="primary"
        type="submit"
        className="w-full"
        disabled={save.isPending}
        ref={saveButtonRef}
        data-testid="save-preferences"
      >
        {save.isPending ? "Saving…" : "Save"}
      </Button>

      <p
        className="sr-only"
        role="status"
        aria-live="polite"
        data-testid="settings-dirty-status"
      >
        {form.formState.isDirty ? "Unsaved changes. Save changes or discard." : ""}
      </p>

      {form.formState.isDirty ? (
        <div
          ref={dockRef}
          className="nx-startdock nx-savedock"
          role="region"
          aria-label="Unsaved changes"
          data-testid="settings-save-bar"
        >
          <div className="nx-startdock-in nx-savedock-in">
            {save.isError ? (
              <p className="nx-savedock-error" data-testid="settings-save-bar-error">
                {save.error.message}
              </p>
            ) : null}
            <Button
              variant="plain"
              type="button"
              // Not `disabled`: that would drop focus from the button mid-save
              // and leave it nowhere if the save then fails.
              aria-disabled={save.isPending}
              onClick={(event) => {
                if (save.isPending) return;
                noteBarPress(event);
                handleDiscard();
              }}
              data-testid="settings-discard-changes"
            >
              Discard
            </Button>
            <Button
              variant="primary"
              type="submit"
              aria-disabled={save.isPending}
              onClick={noteBarPress}
              data-testid="settings-save-changes"
            >
              {save.isPending ? "Saving…" : "Save changes"}
            </Button>
          </div>
        </div>
      ) : null}
    </form>
  );
}
