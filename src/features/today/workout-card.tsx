"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { useActiveSession } from "@/features/workouts/use-active-session";
import { startWorkout } from "@/features/workouts/start-workout";
import type { SnapshotTodayPlanPayload } from "@/lib/workouts/snapshot";

/**
 * Today's workout (phase step 5, PRODUCT_SPEC §14).
 *
 * Renders from the Dexie snapshot before the network is consulted
 * (FRONTEND_DATA_ARCHITECTURE.md §1) — this is the screen a force-quit into
 * airplane mode opens onto, so what it shows must never depend on a request.
 */

const CARD_CLASS =
  "rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-5";

export function WorkoutCard() {
  const router = useRouter();
  const { engine, db } = useSyncEngine();
  const { session, snapshot, isPending } = useActiveSession();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (isPending) {
    return (
      <section className={CARD_CLASS} data-testid="today-workout-loading">
        <p className="text-[var(--color-ink-muted)]">Loading today’s workout…</p>
      </section>
    );
  }

  // A session already under way outranks the plan: resuming is what a refresh
  // or a force-quit mid-workout has to land on.
  if (session) {
    return (
      <section className={CARD_CLASS} data-testid="today-workout-active">
        <h2 className="text-lg font-medium">Workout in progress</h2>
        <p className="mt-2 text-sm text-[var(--color-ink-muted)]">
          Started {formatStartedAt(session.startedAt)}.
        </p>
        <button
          type="button"
          onClick={() => router.push("/workout")}
          className="mt-4 w-full rounded-lg bg-[var(--color-accent)] px-4 py-3 font-medium text-[var(--color-on-accent)]"
          data-testid="resume-workout"
        >
          Resume workout
        </button>
      </section>
    );
  }

  const plan = snapshot?.todayPlan ?? null;

  if (plan === null) {
    return (
      <section className={CARD_CLASS} data-testid="today-workout-none">
        <h2 className="text-lg font-medium">Nothing planned today</h2>
        <p className="mt-2 text-sm text-[var(--color-ink-muted)]">
          Build a fourteen-day cycle and today’s workout shows up here.
        </p>
      </section>
    );
  }

  if (plan.isRest) {
    return (
      <section className={CARD_CLASS} data-testid="today-workout-rest">
        <h2 className="text-lg font-medium">Rest day</h2>
        <p className="mt-2 text-sm text-[var(--color-ink-muted)]">
          Day {plan.dayOffset + 1} of the cycle. Nothing to log.
        </p>
      </section>
    );
  }

  async function start(): Promise<void> {
    if (db === null) {
      setError("This device cannot start a workout offline.");
      return;
    }

    setStarting(true);
    setError(null);

    try {
      await startWorkout(db, plan as SnapshotTodayPlanPayload, {
        exerciseNames: snapshot?.exerciseNames ?? [],
      });
    } catch {
      setStarting(false);
      setError("This device could not start the workout. Nothing was recorded.");
      return;
    }

    // Same order the check-in uses: refresh the engine's view of the queue
    // before anything claims a state, then nudge the drain without waiting on
    // it — the write is already durable.
    await engine?.refreshState();
    void engine?.triggerDrain();

    router.push("/workout");
  }

  return (
    <section className={CARD_CLASS} data-testid="today-workout">
      <h2 className="text-lg font-medium">{plan.name ?? "Today’s workout"}</h2>
      <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
        Day {plan.dayOffset + 1} · {plan.plannedExercises.length}{" "}
        {plan.plannedExercises.length === 1 ? "exercise" : "exercises"}
        {plan.estimatedMinutes === null ? "" : ` · ~${plan.estimatedMinutes} min`}
      </p>

      <ul className="mt-4 flex flex-col gap-2" data-testid="today-exercise-list">
        {[...plan.plannedExercises]
          .sort((a, b) => a.position - b.position)
          .map((planned) => (
            <li key={planned.id} className="flex justify-between gap-3 text-sm">
              <span>{exerciseName(snapshot, planned.exerciseId)}</span>
              <span className="shrink-0 text-[var(--color-ink-muted)]">
                {setsAndReps(planned)}
              </span>
            </li>
          ))}
      </ul>

      {plan.notes === null ? null : (
        <p className="mt-3 text-sm text-[var(--color-ink-muted)]">{plan.notes}</p>
      )}

      <button
        type="button"
        onClick={() => void start()}
        disabled={starting}
        className="mt-4 w-full rounded-lg bg-[var(--color-accent)] px-4 py-3 font-medium text-[var(--color-on-accent)] disabled:opacity-60"
        data-testid="start-workout"
      >
        {starting ? "Starting…" : "Start workout"}
      </button>

      {error === null ? null : (
        <p className="mt-2 text-sm text-[var(--color-danger)]" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * The snapshot carries names only for the exercises it references, not the
 * catalog (§2) — so a missing one means a torn cache, not an unknown exercise,
 * and saying so beats rendering a blank row.
 */
function exerciseName(
  snapshot: { exerciseNames: { id: string; name: string }[] } | null,
  exerciseId: string,
): string {
  return (
    snapshot?.exerciseNames.find((row) => row.id === exerciseId)?.name ??
    "Unnamed exercise"
  );
}

function setsAndReps(
  planned: SnapshotTodayPlanPayload["plannedExercises"][number],
): string {
  const sets = planned.sets ?? 1;

  if (planned.repMin === null && planned.repMax === null) return `${sets} sets`;
  if (planned.repMax === null || planned.repMin === planned.repMax) {
    return `${sets} × ${planned.repMin ?? planned.repMax}`;
  }

  return `${sets} × ${planned.repMin}-${planned.repMax}`;
}

function formatStartedAt(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}
