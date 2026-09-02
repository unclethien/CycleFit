"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { fetchJson } from "@/lib/query/fetch-json";
import { authKeys } from "@/lib/query/keys";
import { SyncEngineProvider } from "@/features/offline/sync-engine-provider";
import { ExerciseCard } from "@/features/workouts/exercise-card";
import { FailedOperations } from "@/features/workouts/failed-operations";
import { FinishWorkout } from "@/features/workouts/finish-workout";
import { TimerBar, type ActiveWork } from "@/features/workouts/timer-bar";
import { useActiveSession } from "@/features/workouts/use-active-session";
import { useWakeLock } from "@/features/workouts/use-wake-lock";
import { readUserIdCookie } from "@/lib/auth/user-cookie";
import { entryUnitFor } from "@/lib/workouts/load-units";
import { blocksFor, type WorkoutEntry } from "@/lib/workouts/exercise-groups";
import { plannedExerciseFor } from "@/lib/workouts/planned-exercise";
import { restAnchorFor } from "@/lib/workouts/rest-timer";
import { durationFrom } from "@/lib/workouts/work-timer";
import { resolveKnownBodyweightKg } from "@/lib/workouts/active-session";
import type { StoppedWork } from "@/features/workouts/set-row";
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

  /**
   * The set currently being timed, and the duration the last stop produced.
   *
   * Component state, by decision taken before this UI existed: `completedAt`
   * minus `durationSeconds` already reconstructs the start, so a persisted
   * field would say a third time what two fields on the wire already say. A
   * discarded page loses a running timer and the user types the duration into
   * the box that is already on the row.
   *
   * One timer at a time, for the whole screen, because a person performs one
   * set at a time. Starting a second replaces the first rather than running
   * two clocks that disagree about what is happening.
   *
   * The stop is kept rather than pushed, because the row owns its own draft —
   * a cardio set records distance, speed and incline beside the duration, so
   * the bar filling in a payload directly would either drop those or fork the
   * write path the row already owns. The row reads the stop and seeds its
   * duration box from it.
   */
  const [running, setRunning] = useState<{
    setId: string;
    startedAtMs: number;
  } | null>(null);
  const [stopped, setStopped] = useState<StoppedWork | null>(null);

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
  const bodyweightKg = resolveKnownBodyweightKg(snapshot, ops);

  /** Built once rather than scanned per card, and read for three fields each. */
  const exercisesById = new Map(
    (snapshot?.exerciseNames ?? []).map((row) => [row.id, row]),
  );

  function startWork(setId: string): void {
    setRunning({ setId, startedAtMs: Date.now() });
  }

  function stopWork(): void {
    if (running === null) return;

    const stoppedAtMs = Date.now();

    setStopped({
      setId: running.setId,
      stoppedAtMs,
      durationSeconds: durationFrom({
        startedAtMs: running.startedAtMs,
        stoppedAtMs,
      }),
    });
    setRunning(null);
  }

  /**
   * The running timer, resolved against the workout it belongs to.
   *
   * Derived during render rather than cleared in an effect, on the same
   * reasoning the rest override's key comparison follows: completing a set that
   * is being timed must not leave one frame in which the bar is still counting
   * a set that is already done. A set that has gone entirely — removed, or
   * absent from a drained projection — ends the timer for the same reason.
   */
  const runningLog =
    running === null
      ? null
      : (active.exerciseLogs.find((log) =>
          log.setLogs.some((set) => set.id === running.setId),
        ) ?? null);

  const timedSet =
    running === null || runningLog === null
      ? null
      : (runningLog.setLogs.find((set) => set.id === running.setId) ?? null);

  const work: ActiveWork | null =
    running === null || runningLog === null || timedSet === null || timedSet.completed
      ? null
      : {
          startedAtMs: running.startedAtMs,
          // Named so the bar says what is being performed, not merely that
          // something is. Falls back rather than hiding the timer: a missing
          // name is not a reason to stop counting a set someone is holding.
          exerciseName: exercisesById.get(runningLog.exerciseId)?.name ?? "this set",
          targetSeconds:
            plannedExerciseFor(snapshot?.todayPlan ?? null, runningLog)
              ?.targetDurationSeconds ?? null,
          onStop: stopWork,
        };

  /** The row's Stop and the bar's Stop agree because both read this. */
  const timingSetId = work === null ? null : (running?.setId ?? null);

  /** The workout as it is performed: supersets and circuits as single blocks. */
  const blocks = blocksFor({ session: active, plan: snapshot?.todayPlan ?? null });

  // Read out here because `card` is a declaration, and TypeScript will not carry
  // the null check above into a function it cannot see the call sites of.
  const activeSessionId = active.id;

  /**
   * The exercise the most recently completed set belongs to, which is where the
   * "go to the next partner" cue goes.
   *
   * Reusing the rest timer's own anchor rather than deciding separately what
   * "just finished" means — two answers to that question would eventually
   * disagree, and this one is already the definition the rest is measured from.
   * The cue itself stays OFF the timer (a D3 decision): it belongs on the card
   * the user is looking at, not in a bar that is counting.
   */
  const anchorLogId =
    restAnchorFor({
      session: active,
      plan: snapshot?.todayPlan ?? null,
      defaultRestSeconds: snapshot?.preferences.restTimerDefaultSeconds ?? 120,
    })?.exerciseLogId ?? null;

  function card(entry: WorkoutEntry, next: WorkoutEntry | null) {
    /**
     * The exercise behind the log row, which carries the two columns that
     * decide what the card renders: `modality` picks the controls and
     * `laterality` decides whether a set is one row or a pair.
     *
     * An exercise the snapshot never named still gets a card. It is a workout
     * someone is part-way through, and a missing name is not a reason to hide
     * the sets they have already logged — the strength variant is the fallback
     * `setVariantFor` would reach anyway.
     */
    const exercise = exercisesById.get(entry.log.exerciseId);

    /**
     * Shown only on the card whose set was just completed, and only while a
     * partner follows it. A cue standing permanently beside every partner would
     * be decoration; this one appears at the one moment it is an instruction.
     */
    const cue =
      next === null || entry.log.id !== anchorLogId
        ? null
        : `Go to ${next.partnerLabel ?? "the next exercise"} now — ${
            exercisesById.get(next.log.exerciseId)?.name ?? "next exercise"
          }`;

    return (
      <ExerciseCard
        key={entry.log.id}
        log={entry.log}
        planned={entry.planned}
        name={exercise?.name ?? "Unnamed exercise"}
        modality={exercise?.modality ?? "strength"}
        laterality={exercise?.laterality ?? null}
        partnerLabel={entry.partnerLabel}
        cue={cue}
        sessionId={activeSessionId}
        exerciseNames={snapshot?.exerciseNames ?? []}
        plan={snapshot?.todayPlan ?? null}
        ops={ops}
        unitSystem={unitSystem}
        unit={entryUnitFor(unitSystem)}
        effortScale={effortScale}
        bodyweightKg={bodyweightKg}
        timingSetId={timingSetId}
        stoppedWork={stopped}
        onStartWork={startWork}
        onStopWork={stopWork}
      />
    );
  }

  return (
    <Shell>
      <FailedOperations sessionId={activeSessionId} ops={ops} />

      <TimerBar
        session={active}
        plan={snapshot?.todayPlan ?? null}
        defaultRestSeconds={snapshot?.preferences.restTimerDefaultSeconds ?? 120}
        work={work}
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
        {blocks.map((block) =>
          block.group === null ? (
            block.entries.map((entry) => card(entry, null))
          ) : (
            <li
              key={block.key}
              className="flex flex-col gap-2 rounded-xl border border-[var(--color-accent)] px-2 py-2"
              data-testid={`group-${block.group.id}`}
            >
              {/*
                What the group IS, said once above its partners rather than
                repeated on each. A superset is one thing the user walks
                through, and its rounds belong to the whole of it.
              */}
              <p className="px-2 text-sm font-medium">
                <span data-testid={`group-label-${block.group.id}`}>{block.label}</span>
                {" · "}
                {block.group.kind === "circuit" ? "Circuit" : "Superset"}
                {block.group.rounds === null ? null : ` · ${block.group.rounds} rounds`}
              </p>

              <ol className="flex flex-col gap-3">
                {block.entries.map((entry, index) =>
                  card(entry, block.entries[index + 1] ?? null),
                )}
              </ol>
            </li>
          ),
        )}
      </ol>

      {/*
        Last on the screen, below the exercises, because that is the order the
        workout happens in — and because a control that ends the session sitting
        above the sets is one mis-tap away from ending a workout someone is
        halfway through.
      */}
      <FinishWorkout session={active} />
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
