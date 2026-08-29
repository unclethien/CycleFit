"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";

import { fetchJson } from "@/lib/query/fetch-json";
import { authKeys } from "@/lib/query/keys";
import { SyncEngineProvider } from "@/features/offline/sync-engine-provider";
import { ExerciseCard } from "@/features/workouts/exercise-card";
import { FailedOperations } from "@/features/workouts/failed-operations";
import { useActiveSession } from "@/features/workouts/use-active-session";
import { readUserIdCookie } from "@/lib/auth/user-cookie";
import { entryUnitFor } from "@/lib/workouts/load-units";
import type { SnapshotTodayPlanPayload } from "@/lib/workouts/snapshot";
import type { SessionUser } from "@/server/auth/session";

/**
 * The logger.
 *
 * D1 landed the route, its precache entry and the session read — the shell an
 * offline cold start has to be able to open. D2 fills it in: set rows that
 * write through the queue, so a workout begun in airplane mode can be performed
 * as well as resumed.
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

  return (
    <Shell>
      <FailedOperations sessionId={active.id} ops={ops} />

      <ol className="flex flex-col gap-3" data-testid="workout-exercise-list">
        {[...active.exerciseLogs]
          .sort((a, b) => a.position - b.position)
          .map((log) => (
            <ExerciseCard
              key={log.id}
              log={log}
              planned={plannedFor(snapshot?.todayPlan ?? null, log)}
              name={
                snapshot?.exerciseNames.find((row) => row.id === log.exerciseId)
                  ?.name ?? "Unnamed exercise"
              }
              sessionId={active.id}
              ops={ops}
              unitSystem={unitSystem}
              unit={entryUnitFor(unitSystem)}
              effortScale={effortScale}
            />
          ))}
      </ol>
    </Shell>
  );
}

/**
 * The plan row a session's exercise came from — its targets and the previous
 * performance the snapshot embedded.
 *
 * Matched on `plannedExerciseId` first, and on the exercise itself only as a
 * fallback: a set added mid-workout has no plan row, and a substitution changes
 * which exercise is being performed without changing which row it replaced.
 */
function plannedFor(
  plan: SnapshotTodayPlanPayload | null,
  log: { plannedExerciseId: string | null; exerciseId: string },
) {
  if (plan === null) return null;

  return (
    plan.plannedExercises.find((planned) => planned.id === log.plannedExerciseId) ??
    plan.plannedExercises.find((planned) => planned.exerciseId === log.exerciseId) ??
    null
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
