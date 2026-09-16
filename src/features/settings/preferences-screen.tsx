/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Settings.jsx, the section layout: Account, General with
 * the unit segmented, During a workout with the rest timer and keep-awake
 * switch, Appearance), licensed AGPL-3.0-or-later; see NOTICE.md. Adapted:
 * the rows are bound to a React Hook Form seeded from the server and saved
 * with one explicit PUT; the equipment set and an About section are
 * CycleFit's own.
 */
"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";

import {
  Button,
  NumberField,
  Row,
  Section,
  SelectRow,
  Segmented,
  Stepper,
  Switch,
  TextField,
} from "@/components/controls";
import { withCoachDefaults } from "@/lib/coach/preferences";
import { signOut } from "@/features/auth/sign-out";
import { EquipmentPicker } from "@/features/onboarding/equipment-picker";
import { TrainingScheduleFields } from "@/features/onboarding/training-schedule-fields";
import { openAccountNameSheet } from "@/features/settings/account-name-sheet";
import { AppearanceSection } from "@/features/settings/appearance-section";
import { openLicenceSheet } from "@/features/settings/licence-sheet";
import { openInstallHelpSheet } from "@/features/pwa/install-help-sheet";
import { NotificationsSection } from "@/features/settings/notifications-section";
import { applyAppearance } from "@/features/ui/theme";
import {
  EFFORT_SCALE_LABELS,
  TRAINING_EXPERIENCE_LABELS,
  UNIT_SYSTEM_LABELS,
} from "@/lib/onboarding/labels";
import {
  EFFORT_SCALES,
  MAX_GOAL_LENGTH,
  TRAINING_EXPERIENCES,
  UNIT_SYSTEMS,
} from "@/lib/onboarding/profile";
import { listTimeZones } from "@/lib/profile/timezone";
import { fromCentimetres, toCentimetres } from "@/lib/workouts/height-units";
import type { UnitSystem } from "@/lib/workouts/load-units";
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

const EFFORT_OPTIONS = EFFORT_SCALES.map((scale) => ({
  value: scale,
  label: scale.toUpperCase(),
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

/** The rest stepper moves in quarter minutes; the field still takes any second. */
const REST_STEP_SECONDS = 15;

export function PreferencesScreen({
  displayName,
  version,
  notice,
  pushEnabled = false,
}: {
  displayName: string;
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
}) {
  const router = useRouter();
  const query = useQuery({
    queryKey: settingsKeys.preferences(),
    queryFn: () => fetchJson<PreferencesPayload>("/api/settings/preferences"),
  });

  return (
    <main className="page">
      <div className="hdr">
        <div>
          <h1>Settings</h1>
          <div className="sub">Manage your training setup and workout preferences.</div>
        </div>
      </div>

      <Section title="Account">
        <Row
          icon="personCircle"
          iconTint="var(--grey)"
          title={displayName}
          subtitle="Signed in with a passkey · tap to rename"
          accessory="chevron"
          onClick={() => openAccountNameSheet(displayName)}
          testId="account-name"
        />
        <Row
          icon="key"
          iconTint="var(--indigo)"
          title="Passkeys and invites"
          href="/settings/security"
          accessory="chevron"
          testId="security-link"
        />
        <Row
          icon="signOut"
          iconTint="var(--red)"
          title="Sign out"
          danger
          onClick={() => void signOut(router)}
          testId="sign-out"
        />
      </Section>

      {query.isPending ? (
        <p className="small dim">Loading…</p>
      ) : query.isError ? (
        <p role="alert" className="small err" data-testid="preferences-load-error">
          {query.error.message}
        </p>
      ) : (
        <PreferencesForm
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

      <Section title="About">
        {/*
          Outside the preferences form on purpose, and a sheet rather than a
          link: re-reading the install steps must not discard a half-edited
          Settings page or re-run the post-registration walkthrough.
        */}
        <Row
          icon="download"
          iconTint="var(--blue)"
          title="How to install CycleFit"
          subtitle="Home Screen install keeps offline workouts safe."
          accessory="chevron"
          onClick={openInstallHelpSheet}
          testId="install-help-row"
        />
        <Row icon="info" iconTint="var(--blue)" title="Version" value={version} />
        {notice === null ? (
          <Row
            icon="shield"
            iconTint="var(--teal)"
            title="Licence"
            subtitle="AGPL-3.0-or-later · derived from openGym"
          />
        ) : (
          <Row
            icon="shield"
            iconTint="var(--teal)"
            title="Licence"
            subtitle="AGPL-3.0-or-later · derived from openGym"
            accessory="chevron"
            onClick={() => openLicenceSheet(notice)}
            testId="licence-row"
          />
        )}
      </Section>
    </main>
  );
}

/**
 * Mounted only once the read has landed, so `defaultValues` seeds from real
 * answers — a blank form here would save blanks over them.
 */
function PreferencesForm({
  initial,
  equipment,
}: {
  initial: Preferences;
  equipment: EquipmentOption[];
}) {
  const queryClient = useQueryClient();

  const form = useForm<PreferencesInput, unknown, Preferences>({
    resolver: zodResolver(preferencesSchema),
    defaultValues: {
      ...initial,
      ...withCoachDefaults(initial),
      // A profile that predates the question has no experience stored; the
      // onboarding form shows the same first level rather than a blank row.
      trainingExperience: initial.trainingExperience ?? "beginner",
    },
  });

  const unitSystem = useWatch({ control: form.control, name: "unitSystem" });
  const effortScale = useWatch({ control: form.control, name: "effortScale" });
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

  /**
   * Appearance previews as it is picked, without touching the mirror the
   * pre-paint script reads: an unsaved pick must not survive a reload. Leaving
   * the screen puts the last SAVED choice back, so a preview never outlives
   * the form that made it.
   */
  const saved = useRef({ theme: initial.theme, accent: initial.accent });
  useEffect(() => {
    applyAppearance({ theme, accent }, { mirror: false });
  }, [theme, accent]);
  useEffect(() => () => applyAppearance(saved.current), []);

  const save = useMutation({
    mutationFn: (input: Preferences) =>
      fetchJson<{ preferences: Preferences }>("/api/settings/preferences", {
        method: "PUT",
        body: JSON.stringify(input),
      }),
    onSuccess: (result) => {
      queryClient.setQueryData<PreferencesPayload>(settingsKeys.preferences(), (old) =>
        old ? { ...old, preferences: result.preferences } : old,
      );
      saved.current = {
        theme: result.preferences.theme,
        accent: result.preferences.accent,
      };
      applyAppearance(saved.current);
      // The logger reads these from the snapshot and `/today` reads the unit
      // from the onboarding status; both are stale the moment this saved.
      void queryClient.invalidateQueries({ queryKey: workoutKeys.snapshots() });
      void queryClient.invalidateQueries({ queryKey: onboardingKeys.all });
    },
  });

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
      noValidate
      data-testid="preferences-form"
      onSubmit={(event) => {
        // The `.catch` discards the rejection at this call site only; the
        // mutation's own isError/error still drive the message below.
        void form.handleSubmit((values) =>
          save.mutateAsync(values).catch(() => undefined),
        )(event);
      }}
    >
      <Section
        title="Profile"
        footer={
          (goalError ?? heightError) ? (
            <>
              {goalError ? (
                <span className="err" role="alert" data-testid="goal-error">
                  {goalError}
                </span>
              ) : null}
              {goalError && heightError ? " " : null}
              {heightError ? (
                <span
                  id="height-error"
                  className="err"
                  role="alert"
                  data-testid="height-error"
                >
                  {heightError}
                </span>
              ) : null}
            </>
          ) : (
            "What the planner builds around. Your time zone decides which day is today for your plan; leave the goal or your height blank to keep what is stored."
          )
        }
      >
        <Row title={<label htmlFor="primary-goal">Training for</label>}>
          <TextField
            id="primary-goal"
            style={{ width: "60%", minWidth: 0 }}
            maxLength={MAX_GOAL_LENGTH}
            autoComplete="off"
            placeholder="e.g. Squat 405"
            aria-invalid={Boolean(goalError)}
            aria-describedby={goalError ? "goal-error" : undefined}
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
        </Row>
        <SelectRow
          icon="flame"
          iconTint="var(--purple)"
          title="Experience"
          sheetTitle="How long have you been training?"
          value={trainingExperience ?? "beginner"}
          options={EXPERIENCE_OPTIONS}
          onChange={(value) => form.setValue("trainingExperience", value, write)}
          testId="preferences-experience"
        />
        <Row title="Height">
          {/*
            Remounted when the units change, so the fields are re-seeded from
            the stored centimetres once per toggle rather than converted back
            and forth while someone types.
          */}
          <HeightFields
            key={unitSystem}
            unitSystem={unitSystem}
            heightCm={heightCm}
            invalid={Boolean(heightError)}
            onChange={(cm) => form.setValue("heightCm", cm, write)}
          />
        </Row>
        <SelectRow
          icon="timer"
          iconTint="var(--blue)"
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
            style={{ width: "60%", minWidth: 0 }}
            maxLength={40}
            autoComplete="off"
            aria-invalid={Boolean(coachNameError)}
            aria-describedby={coachNameError ? "coach-name-error" : undefined}
            {...form.register("coachName")}
          />
        </Row>
        {coachNameError ? (
          <p id="coach-name-error" className="small err" role="alert">
            {coachNameError}
          </p>
        ) : null}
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
            className="seg-inline"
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
        <Row
          icon="scale"
          iconTint="var(--teal)"
          title="Units"
          subtitle={UNIT_SYSTEM_LABELS[unitSystem]}
        >
          <Segmented
            className="seg-inline"
            aria-label="Units"
            testId="preferences-unit-system"
            options={UNIT_OPTIONS}
            value={unitSystem}
            onChange={(value) => form.setValue("unitSystem", value, write)}
          />
        </Row>
        <Row
          icon="flame"
          iconTint="var(--purple)"
          title="Effort per set"
          subtitle={EFFORT_SCALE_LABELS[effortScale]}
        >
          <Segmented
            className="seg-inline"
            aria-label="Effort per set"
            testId="preferences-effort-scale"
            options={EFFORT_OPTIONS}
            value={effortScale}
            onChange={(value) => form.setValue("effortScale", value, write)}
          />
        </Row>
      </Section>

      <section className="sect">
        <h2 className="sect-t">Training schedule</h2>
        <p className="sect-f">
          Schedule changes apply to future drafts only. Your active cycles stay
          unchanged.
        </p>
        {/*
          Always here, not only for a profile that never answered. Onboarding
          promises the answers can be changed later in Settings, and session
          length, variety and restrictions are only editable there — a link that
          disappeared the moment someone finished onboarding took the rest of
          their setup with it.
        */}
        <div className="sect-b">
          <Row
            icon="calendar"
            iconTint="var(--indigo)"
            title={
              availableDays == null
                ? "Set up your training schedule"
                : "Open training setup"
            }
            subtitle={
              availableDays == null
                ? "Choose your available days in training setup."
                : "Session length, variety and restrictions live here."
            }
            href="/onboarding"
            accessory="chevron"
            testId="training-setup-link"
          />
        </div>
        {/*
          Said rather than silently risked: training setup is its own route, so
          anything typed here and not saved does not travel with it.
        */}
        {form.formState.isDirty ? (
          <p className="sect-f err" data-testid="training-setup-unsaved">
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
            <span className="err" role="alert" data-testid="rest-seconds-error">
              {restError}
            </span>
          ) : (
            `Rest defaults to this many seconds (${String(MIN_REST_SECONDS)}–${String(MAX_REST_SECONDS)}) unless an exercise sets its own.`
          )
        }
      >
        <Row icon="timer" iconTint="var(--orange)" title="Rest timer">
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
          icon="sun"
          iconTint="var(--yellow)"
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
            shouldValidate: form.formState.isSubmitted,
          })
        }
        error={form.formState.errors.equipmentSlugs?.message}
      />

      {save.isError ? (
        <p className="small err" role="alert" data-testid="submit-error">
          {save.error.message}
        </p>
      ) : null}

      {save.isSuccess ? (
        <p className="small dim" data-testid="preferences-saved">
          Saved. Workout preferences apply the next time the workout screen loads.
          Schedule changes apply to future drafts only; active cycles stay unchanged.
        </p>
      ) : null}

      <Button
        variant="primary"
        type="submit"
        className="formsubmit"
        disabled={save.isPending}
        data-testid="save-preferences"
      >
        {save.isPending ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}

/**
 * Height, entered in the unit system the screen is currently showing.
 *
 * Imperial is two whole-number fields composed into the one stored value, and
 * the pair is this component's own state: the display number is what someone
 * is working with, and deriving it back from the centimetres on every
 * keystroke is the convert-and-convert-back chain `load-units.ts` warns about.
 *
 * A blank field yields `undefined`, which the Route Handler reads as "leave the
 * stored height alone" — the same reasoning the goal field's `setValueAs`
 * carries above.
 */
function HeightFields({
  unitSystem,
  heightCm,
  invalid,
  onChange,
}: {
  unitSystem: UnitSystem;
  heightCm: number | undefined;
  invalid: boolean;
  onChange: (cm: number | undefined) => void;
}) {
  const [imperial, setImperial] = useState<{
    feet: number | null;
    inches: number | null;
  }>(() =>
    heightCm === undefined ? { feet: null, inches: null } : fromCentimetres(heightCm),
  );

  const describedBy = invalid ? "height-error" : undefined;

  if (unitSystem === "metric") {
    return (
      <div className="row" style={{ gap: 8 }}>
        <NumberField
          aria-label="Height in centimetres"
          aria-invalid={invalid}
          aria-describedby={describedBy}
          decimal={false}
          nullable
          className="field"
          style={{ width: 88 }}
          data-testid="preferences-height-cm"
          value={heightCm ?? null}
          onChange={(value) => onChange(value ?? undefined)}
        />
        <span className="muted small">cm</span>
      </div>
    );
  }

  const write = (next: { feet: number | null; inches: number | null }): void => {
    setImperial(next);
    onChange(
      next.feet === null && next.inches === null
        ? undefined
        : toCentimetres(next.feet ?? 0, next.inches ?? 0),
    );
  };

  return (
    <div className="row" style={{ gap: 8 }}>
      <NumberField
        aria-label="Height in feet"
        aria-invalid={invalid}
        aria-describedby={describedBy}
        decimal={false}
        nullable
        className="field"
        style={{ width: 64 }}
        data-testid="preferences-height-feet"
        value={imperial.feet}
        onChange={(value) => write({ ...imperial, feet: value })}
      />
      <span className="muted small">ft</span>
      <NumberField
        aria-label="Height in inches"
        aria-invalid={invalid}
        aria-describedby={describedBy}
        decimal={false}
        nullable
        className="field"
        style={{ width: 64 }}
        data-testid="preferences-height-inches"
        value={imperial.inches}
        onChange={(value) => write({ ...imperial, inches: value })}
      />
      <span className="muted small">in</span>
    </div>
  );
}
