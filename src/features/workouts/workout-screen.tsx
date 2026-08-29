"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { fetchJson } from "@/lib/query/fetch-json";
import { authKeys } from "@/lib/query/keys";
import { SyncEngineProvider } from "@/features/offline/sync-engine-provider";
import { ExerciseCard } from "@/features/workouts/exercise-card";
import { FailedOperations } from "@/features/workouts/failed-operations";
import { RestTimer } from "@/features/workouts/rest-timer";
import { useActiveSession } from "@/features/workouts/use-active-session";
import { useWakeLock } from "@/features/workouts/use-wake-lock";
import { readUserIdCookie } from "@/lib/auth/user-cookie";
import { entryUnitFor } from "@/lib/workouts/load-units";
import { plannedExerciseFor } from "@/lib/workouts/planned-exercise";
import type { SessionUser } from "@/server/auth/session";

/**
 * The logger.
 *
 * D1 landed the route, its precache entry and the session read — the shell an
 * offline cold start has to be able to open. D2 fills it in: set rows that
 * write through the queue, so a workout begun in airplane mode can be performed
 * as well as resumed. D3 adds the rest between those sets, and asks the phone
 * not to fall asleep during it.
 *
 * Everything the screen needs comes from the Dexie snapshot and the queue, read
 * together (OFFLINE_SYNC.md §2). Nothing here waits on a network, including the
 * unit a load is shown in — that arrives in the snapshot for exactly this
 * reason.
 */

export function WorkoutScreen() {
  const session = useQuery({
    queryKey: authKeys.session(),
    queryFn: () => fetchJson<{ user: SessionUser | null }>("/api/auth/session"),
    // Offline this rejects, and the shell must still render — the workout lives
    // in Dexie, not behind this request.
    retry: false,
  });

  /**
   * Offline, the cookie is the only answer available.
   *
   * The session endpoint is never SW-cached (src/app/sw.ts) and the token is
   * httpOnly, so a force-quit into airplane mode cannot verify who is signed in
   * — and the queue is one database per user, so without an id there is nothing
   * to open. The accepted trade is that offline, "signed in" means "this device
   * was last used by this person"; anything reaching the server still carries
   * the real session cookie, and a stale one lands on the reauth-required path.
   *
   * Read during render rather than in an effect so the first paint of a cold
   * start already has it. `document.cookie` is a synchronous read of state the
   * browser already holds.
   */
  const userId = session.data?.user?.id ?? readUserIdCookie();

  if (userId === null) {
    return (
      <Shell>
        <p className="text-[var(--color-ink-muted)]">
          {session.isPending ? "Loading…" : "Sign in to see your workout."}
        </p>
      </Shell>
    );
  }

  return (
    <SyncEngineProvider userId={userId}>
      <ActiveWorkout />
    </SyncEngineProvider>
  );
}

function ActiveWorkout() {
  const { session: active, snapshot, ops, isPending } = useActiveSession();

  /**
   * Whether to hold the screen awake: the user's tap if they have made one, and
   * their profile's setting otherwise.
   *
   * Derived rather than seeded into state. The snapshot is an asynchronous
   * Dexie read, so it is null on the first render — a `useState` initialised
   * from it would capture the fallback and keep it, and someone whose profile
   * turns Wake Lock off would have it requested anyway the moment their cached
   * workout loaded.
   *
   * The tap is for this workout only. Making it durable would mean an online
   * profile write (in a gym with no signal), an eleventh operation kind, or
   * localStorage shadowing a column the coming settings screen will own — and
   * the setting already defaults to on, so the cost of the simple thing is one
   * tap by whoever dislikes it.
   */
  const [wakeLockChoice, setWakeLockChoice] = useState<boolean | null>(null);
  const wakeLockWanted =
    wakeLockChoice ?? snapshot?.preferences.wakeLockEnabled ?? true;

  // Held for the whole workout, not only during a rest: §13 asks for Wake Lock
  // "during active workout", and the longest a screen goes untouched is a set.
  const wakeLock = useWakeLock(active !== null && wakeLockWanted);

  if (isPending) {
    return (
      <Shell>
        <p className="text-[var(--color-ink-muted)]">Loading your workout…</p>
      </Shell>
    );
  }

  if (active === null) {
    return (
      <Shell>
        {/*
          Shown here too, and over every group rather than one workout's.
          Resolving to no session is itself something a parked operation can
          cause — an end operation the server refuses leaves the queue saying
          the workout is over and the group halted — and a recovery surface
          that only existed beside an active workout would disappear precisely
          when it was the only way out.
        */}
        <FailedOperations ops={ops} />
        <p data-testid="workout-none">No workout in progress.</p>
        <Link href="/today" className="underline" data-testid="workout-today-link">
          Back to today
        </Link>
      </Shell>
    );
  }

  /**
   * The column defaults, for the case where there is no cached snapshot at all
   * — a workout begun from a queued `start_session` on a device whose cache was
   * cleared, or one written by a build from before `preferences` existed.
   *
   * A metric user would then be shown pounds until the next online refresh.
   * Accepted rather than guessed around: there is nowhere offline to learn the
   * real answer, and the alternative is refusing to render a workout that is
   * under way.
   */
  const unitSystem = snapshot?.preferences.unitSystem ?? "imperial";
  const effortScale = snapshot?.preferences.effortScale ?? "rir";

  /** Built once rather than scanned per card, and read for three fields each. */
  const exercisesById = new Map(
    (snapshot?.exerciseNames ?? []).map((row) => [row.id, row]),
  );

  return (
    <Shell>
      <FailedOperations sessionId={active.id} ops={ops} />

      <RestTimer
        session={active}
        plan={snapshot?.todayPlan ?? null}
        defaultRestSeconds={snapshot?.preferences.restTimerDefaultSeconds ?? 120}
      />

      {wakeLock.supported ? (
        <button
          type="button"
          data-testid="wake-lock-toggle"
          aria-pressed={wakeLockWanted}
          className="min-h-11 self-start rounded-lg border border-[var(--color-border-subtle)] px-4 text-sm"
          onClick={() => setWakeLockChoice(!wakeLockWanted)}
        >
          {wakeLockWanted ? "Screen stays awake" : "Screen may sleep"}
        </button>
      ) : null}

      <ol className="flex flex-col gap-3" data-testid="workout-exercise-list">
        {[...active.exerciseLogs]
          .sort((a, b) => a.position - b.position)
          .map((log) => {
            /**
             * The exercise behind the log row, which carries the two columns
             * that decide what the card renders: `modality` picks the controls
             * and `laterality` decides whether a set is one row or a pair.
             *
             * An exercise the snapshot never named still gets a card. It is a
             * workout someone is part-way through, and a missing name is not a
             * reason to hide the sets they have already logged — the strength
             * variant is the fallback `setVariantFor` would reach anyway.
             */
            const exercise = exercisesById.get(log.exerciseId);

            return (
              <ExerciseCard
                key={log.id}
                log={log}
                planned={plannedExerciseFor(snapshot?.todayPlan ?? null, log)}
                name={exercise?.name ?? "Unnamed exercise"}
                modality={exercise?.modality ?? "strength"}
                laterality={exercise?.laterality ?? null}
                sessionId={active.id}
                ops={ops}
                unitSystem={unitSystem}
                unit={entryUnitFor(unitSystem)}
                effortScale={effortScale}
              />
            );
          })}
      </ol>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-6 px-6 py-10">
      <header className="flex items-baseline justify-between">
        <h1 className="text-2xl font-semibold">Workout</h1>
        <Link href="/today" className="text-sm text-[var(--color-ink-muted)] underline">
          Today
        </Link>
      </header>
      {children}
    </main>
  );
}
