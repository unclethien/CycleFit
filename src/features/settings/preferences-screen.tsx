"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { useForm, useWatch } from "react-hook-form";

import { FieldError } from "@/features/forms/fields";
import { EquipmentPicker } from "@/features/onboarding/equipment-picker";
import { AppearanceSection } from "@/features/settings/appearance-section";
import { applyAppearance } from "@/features/ui/theme";
import { EFFORT_SCALE_LABELS, UNIT_SYSTEM_LABELS } from "@/lib/onboarding/labels";
import { EFFORT_SCALES, UNIT_SYSTEMS } from "@/lib/onboarding/profile";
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
 * snapshot itself (OFFLINE_SYNC.md §2).
 */

type PreferencesPayload = { preferences: Preferences; equipment: EquipmentOption[] };

const INPUT_CLASS =
  "rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3";

export function PreferencesScreen() {
  const query = useQuery({
    queryKey: settingsKeys.preferences(),
    queryFn: () => fetchJson<PreferencesPayload>("/api/settings/preferences"),
  });

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-6 px-6 py-10">
      <header className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold">Settings</h1>
        <p className="text-sm text-[var(--color-ink-muted)]">
          Changes apply the next time the workout screen loads.
        </p>
      </header>

      {query.isPending ? (
        <p className="text-sm text-[var(--color-ink-muted)]">Loading…</p>
      ) : query.isError ? (
        <p
          role="alert"
          className="text-sm text-[var(--color-danger)]"
          data-testid="preferences-load-error"
        >
          {query.error.message}
        </p>
      ) : (
        <PreferencesForm
          initial={query.data.preferences}
          equipment={query.data.equipment}
        />
      )}

      <Link
        href="/settings/security"
        className="text-sm underline"
        data-testid="security-link"
      >
        Passkeys and invites
      </Link>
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
    defaultValues: initial,
  });

  const equipmentSlugs = useWatch({ control: form.control, name: "equipmentSlugs" });
  const theme = useWatch({ control: form.control, name: "theme" });
  const accent = useWatch({ control: form.control, name: "accent" });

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

  return (
    <form
      className="flex flex-col gap-6"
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
      <label className="flex flex-col gap-2">
        <span className="text-sm">Units</span>
        <select
          data-testid="preferences-unit-system"
          className={INPUT_CLASS}
          {...form.register("unitSystem")}
        >
          {UNIT_SYSTEMS.map((unit) => (
            <option key={unit} value={unit}>
              {UNIT_SYSTEM_LABELS[unit]}
            </option>
          ))}
        </select>
      </label>

      <label className="flex flex-col gap-2">
        <span className="text-sm">How do you rate effort?</span>
        <select
          data-testid="preferences-effort-scale"
          className={INPUT_CLASS}
          {...form.register("effortScale")}
        >
          {EFFORT_SCALES.map((scale) => (
            <option key={scale} value={scale}>
              {EFFORT_SCALE_LABELS[scale]}
            </option>
          ))}
        </select>
      </label>

      <label className="flex flex-col gap-2">
        <span className="text-sm">
          Rest timer default, in seconds ({MIN_REST_SECONDS}–{MAX_REST_SECONDS})
        </span>
        <input
          type="number"
          inputMode="numeric"
          min={MIN_REST_SECONDS}
          max={MAX_REST_SECONDS}
          data-testid="preferences-rest-seconds"
          aria-invalid={
            form.formState.errors.restTimerDefaultSeconds ? "true" : "false"
          }
          className={INPUT_CLASS}
          {...form.register("restTimerDefaultSeconds", { valueAsNumber: true })}
        />
        <FieldError
          message={form.formState.errors.restTimerDefaultSeconds?.message}
          testId="rest-seconds-error"
        />
      </label>

      <label className="flex items-start gap-3">
        <input
          type="checkbox"
          data-testid="preferences-wake-lock"
          className="mt-1"
          {...form.register("wakeLockEnabled")}
        />
        <span className="flex flex-col gap-1">
          <span className="text-sm">Keep the screen awake during a workout</span>
          <span className="text-xs text-[var(--color-ink-muted)]">
            A convenience for the logger; it never affects what gets logged.
          </span>
        </span>
      </label>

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
        <p className="text-sm text-[var(--color-danger)]" data-testid="submit-error">
          {save.error.message}
        </p>
      ) : null}

      {save.isSuccess ? (
        <p
          className="text-sm text-[var(--color-ink-muted)]"
          data-testid="preferences-saved"
        >
          Saved. Applies the next time the workout screen loads.
        </p>
      ) : null}

      <button
        type="submit"
        disabled={save.isPending}
        data-testid="save-preferences"
        className="rounded-lg bg-[var(--color-accent)] px-4 py-3 font-medium text-[var(--color-accent-ink)] disabled:opacity-40"
      >
        {save.isPending ? "Saving…" : "Save"}
      </button>
    </form>
  );
}
