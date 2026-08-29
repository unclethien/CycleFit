"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";

import { fetchJson } from "@/lib/query/fetch-json";
import { authKeys } from "@/lib/query/keys";
import { SyncEngineProvider } from "@/features/offline/sync-engine-provider";
import { useActiveSession } from "@/features/workouts/use-active-session";
import { readUserIdCookie } from "@/lib/auth/user-cookie";
import type { SessionUser } from "@/server/auth/session";

/**
 * The logger shell.
 *
 * D1 lands the route, its precache entry and the session read — the shell that
 * an offline cold start has to be able to open. Set logging itself is D2; what
 * this proves now is that a workout started in airplane mode is still there
 * after a force-quit, which is the plumbing everything else sits on.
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
  const { session: active, snapshot, isPending } = useActiveSession();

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
        <p data-testid="workout-none">No workout in progress.</p>
        <Link href="/today" className="underline" data-testid="workout-today-link">
          Back to today
        </Link>
      </Shell>
    );
  }

  return (
    <Shell>
      <ol className="flex flex-col gap-3" data-testid="workout-exercise-list">
        {[...active.exerciseLogs]
          .sort((a, b) => a.position - b.position)
          .map((log) => (
            <li
              key={log.id}
              className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3"
            >
              <p className="font-medium">
                {snapshot?.exerciseNames.find((row) => row.id === log.exerciseId)
                  ?.name ?? "Unnamed exercise"}
              </p>
              <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
                {log.setLogs.length} {log.setLogs.length === 1 ? "set" : "sets"}
              </p>
            </li>
          ))}
      </ol>

      <p className="text-sm text-[var(--color-ink-muted)]">
        Logging sets arrives in the next slice.
      </p>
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
