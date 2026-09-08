/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Workout.jsx `ActiveWorkout`), licensed AGPL-3.0-or-later;
 * see NOTICE.md. Adapted: the header (discard, name and elapsed, finish),
 * the `.wprog` progress line, the superset card and the finish button are
 * openGym's; everything the screen knows comes from CycleFit's offline
 * snapshot and queue.
 */
"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/controls";
import { Icon } from "@/components/icon";
import { fetchJson } from "@/lib/query/fetch-json";
import { authKeys } from "@/lib/query/keys";
import {
  SyncEngineProvider,
  useSyncEngine,
} from "@/features/offline/sync-engine-provider";
import {
  openSheet,
  type SheetHandle,
  type SheetRender,
} from "@/features/ui/sheet-store";
import { BodyweightSheet } from "@/features/workouts/bodyweight-sheet";
import { ExerciseCard } from "@/features/workouts/exercise-card";
import { FailedOperations } from "@/features/workouts/failed-operations";
import { AbandonConfirm, FinishSheet } from "@/features/workouts/finish-workout";
import { TimerBar } from "@/features/workouts/timer-bar";
import { useActiveSession } from "@/features/workouts/use-active-session";
import { useWakeLock } from "@/features/workouts/use-wake-lock";
import { WorkTimerSheet } from "@/features/workouts/work-timer";
import { readUserIdCookie } from "@/lib/auth/user-cookie";
import { todayLocalDate } from "@/lib/dates/local-date";
import { entryUnitFor } from "@/lib/workouts/load-units";
import { blocksFor, type WorkoutEntry } from "@/lib/workouts/exercise-groups";
import { setVariantFor } from "@/lib/workouts/modality";
import { plannedExerciseFor } from "@/lib/workouts/planned-exercise";
import { formatRest, restAnchorFor } from "@/lib/workouts/rest-timer";
import { durationFrom } from "@/lib/workouts/work-timer";
import {
  hasBodyweightForDate,
  resolveKnownBodyweightKg,
} from "@/lib/workouts/active-session";
import {
  completedSetCount,
  elapsedSeconds,
  personalRecords,
  volumeKg,
} from "@/lib/workouts/workout-summary";
import type { StoppedWork } from "@/features/workouts/set-row";
import type { SessionUser } from "@/server/auth/session";

/**
 * The logger.
 *
 * D1 landed the route, its precache entry and the session read — the shell an
 * offline cold start has to be able to open. D2 filled it in with set rows that
 * write through the queue, so a workout begun in airplane mode can be performed
 * as well as resumed. D3 added the rest between those sets, and asked the phone
 * not to fall asleep during it. This is the same screen in openGym's grammar:
 * a centred header with the day and the clock, a progress line, one block per
 * exercise, and sheets for what interrupts a set.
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
        <p className="muted">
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
  const { engine, db } = useSyncEngine();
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
   * localStorage shadowing a column the settings screen owns — and the setting
   * already defaults to on, so the cost of the simple thing is one tap by
   * whoever dislikes it.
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
   * the sheet filling in a payload directly would either drop those or fork the
   * write path the row already owns. The row reads the stop and seeds its
   * duration box from it.
   */
  const [running, setRunning] = useState<{ setId: string; startedAtMs: number } | null>(
    null,
  );
  const [stopped, setStopped] = useState<StoppedWork | null>(null);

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
  const unit = entryUnitFor(unitSystem);
  const effortScale = snapshot?.preferences.effortScale ?? "rir";
  const bodyweightKg = resolveKnownBodyweightKg(snapshot, ops);
  const plan = snapshot?.todayPlan ?? null;

  /** Built once rather than scanned per card, and read for three fields each. */
  const exercisesById = new Map(
    (snapshot?.exerciseNames ?? []).map((row) => [row.id, row]),
  );
  const nameFor = (exerciseId: string): string =>
    exercisesById.get(exerciseId)?.name ?? "Unnamed exercise";

  function startWork(setId: string): void {
    setRunning({ setId, startedAtMs: Date.now() });
  }

  function stopWork(): void {
    if (running === null) return;

    const stoppedAtMs = Date.now();

    setStopped({
      setId: running.setId,
      stoppedAtMs,
      durationSeconds: durationFrom({ startedAtMs: running.startedAtMs, stoppedAtMs }),
    });
    setRunning(null);
  }

  /**
   * The running timer, resolved against the workout it belongs to.
   *
   * Derived during render rather than cleared in an effect, on the same
   * reasoning the rest override's key comparison follows: completing a set that
   * is being timed must not leave one frame in which the clock is still
   * counting a set that is already done. A set that has gone entirely —
   * removed, or absent from a drained projection — ends the timer for the same
   * reason.
   */
  const runningLog =
    running === null || active === null
      ? null
      : (active.exerciseLogs.find((log) =>
          log.setLogs.some((set) => set.id === running.setId),
        ) ?? null);
  const timedSet =
    running === null || runningLog === null
      ? null
      : (runningLog.setLogs.find((set) => set.id === running.setId) ?? null);
  const work =
    running === null || runningLog === null || timedSet === null || timedSet.completed
      ? null
      : {
          startedAtMs: running.startedAtMs,
          // Named so the sheet says what is being performed, not merely that
          // something is. Falls back rather than hiding the timer: a missing
          // name is not a reason to stop counting a set someone is holding.
          exerciseName: exercisesById.get(runningLog.exerciseId)?.name ?? "this set",
          targetSeconds:
            plannedExerciseFor(plan, runningLog)?.targetDurationSeconds ?? null,
        };

  /**
   * The work timer is a locked centre sheet for as long as `work` resolves.
   *
   * Opened and closed from here rather than by the row, because what ends it is
   * not only Stop: the set being completed, removed or drained away all derive
   * `work` back to null, and the sheet has to go with it. Stop reads the
   * CURRENT `stopWork` through a ref, so a sheet opened one render ago cannot
   * stop a timer that has since been replaced.
   */
  const stopWorkRef = useRef(stopWork);
  useEffect(() => {
    stopWorkRef.current = stopWork;
  });
  const workSheet = useRef<SheetHandle | null>(null);
  const workKey = work === null ? null : `${work.startedAtMs}:${work.exerciseName}`;

  useEffect(() => {
    if (work === null) {
      workSheet.current?.close();
      workSheet.current = null;
      return;
    }
    if (workSheet.current !== null) return;

    workSheet.current = openSheet(
      () => (
        <WorkTimerSheet
          startedAtMs={work.startedAtMs}
          exerciseName={work.exerciseName}
          targetSeconds={work.targetSeconds}
          onStop={() => stopWorkRef.current()}
        />
      ),
      { kind: "center", locked: true },
    );
    // `workKey` is the value identity of `work`, which is rebuilt every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workKey]);

  // A sheet left open by an unmount mid-set would sit over Today.
  useEffect(() => () => workSheet.current?.close(), []);

  /**
   * The weigh-in, asked once per visit and only when today needs one: the
   * workout has bodyweight or assisted sets, and neither the queue nor the
   * snapshot has a measurement for today (`hasBodyweightForDate`). Asked from
   * here rather than from the first such row so it comes before the first set,
   * not in the middle of it.
   */
  const today = todayLocalDate();
  const needsBodyweight =
    active !== null &&
    !hasBodyweightForDate(snapshot, ops, today) &&
    active.exerciseLogs.some((log) => {
      const kind = setVariantFor({
        modality: exercisesById.get(log.exerciseId)?.modality ?? "strength",
        targetAssistedLoadKg: plannedExerciseFor(plan, log)?.targetAssistedLoadKg,
      }).kind;
      return kind === "bodyweight" || kind === "assisted";
    });
  const bodyweightAsked = useRef(false);

  useEffect(() => {
    if (!needsBodyweight || bodyweightAsked.current || isPending) return;
    bodyweightAsked.current = true;

    openSheet(
      (close) => (
        <BodyweightSheet
          knownKg={bodyweightKg}
          unit={unitSystem === "metric" ? "kg" : "lb"}
          date={today}
          engine={engine}
          db={db}
          close={close}
        />
      ),
      { kind: "center" },
    );
    // Opened for the values at the moment it is first needed; later changes
    // are what the sheet itself writes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsBodyweight, isPending]);

  /**
   * The finish sheet, kept on the workout as it stands rather than as it stood.
   *
   * `openSheet` stores the closure it is handed and `<Sheets />` re-runs it only
   * when the store itself changes, so the session that closure captured at the
   * tap is the session the summary keeps. Finish tapped in the same moment as
   * Complete captures the set as not yet logged — the row is drawn from the queue
   * read that has not landed yet — and the sheet then goes on reporting
   * "0 sets logged" over a row the screen has already drawn as done. The same
   * freeze covers every later change, including the snapshot refresh that follows
   * a drain.
   *
   * Re-registering the body when the numbers change is what makes the sheet
   * follow the screen. It keeps its own state across the swap — the two answers,
   * the note, and the clock it stopped when it opened — because neither the
   * element's type nor its place in the stack changes.
   *
   * The records are read off the same session, so the PR tile cannot claim a
   * record for a set the count beside it does not include. `AbandonConfirm` needs
   * none of this: the one field it reads is the session id, and nothing can
   * change that while it is open.
   */
  const finishRecords =
    active === null
      ? []
      : personalRecords({
          session: active,
          plannedFor: (log) => plannedExerciseFor(plan, log),
          nameFor: (log) => nameFor(log.exerciseId),
        });

  const finishSheet = useRef<SheetHandle | null>(null);
  const finishBody = useRef<SheetRender>(() => null);
  useEffect(() => {
    finishBody.current = (close) =>
      active === null ? null : (
        <FinishSheet
          session={active}
          records={finishRecords}
          unit={unit}
          engine={engine}
          db={db}
          close={close}
        />
      );
  });

  /**
   * The value identity of everything the sheet shows.
   *
   * Keyed on the numbers rather than on the session, because `projectPendingOps`
   * mints a fresh session object every render: an effect keyed on that would
   * write to the sheet store on every pass, whether or not the workout had moved.
   *
   * Null once there is no workout left to summarise, which is also what keeps the
   * sheet whole while it is being submitted: finishing resolves the session away
   * before the sheet has closed itself, and re-registering a body for no session
   * would empty the sheet under the tap that was ending it.
   */
  const finishSummaryKey =
    active === null
      ? null
      : [
          active.id,
          active.startedAt,
          completedSetCount(active),
          volumeKg(active),
          finishRecords
            .map((record) => `${record.exerciseLogId}:${String(record.loadKg)}`)
            .join(","),
        ].join("|");

  useEffect(() => {
    if (finishSummaryKey === null) return;
    finishSheet.current?.update(finishBody.current);
  }, [finishSummaryKey]);

  if (isPending) {
    return (
      <Shell>
        <p className="muted">Loading your workout…</p>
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
        <div className="empty" data-testid="workout-none">
          <div className="ico">
            <Icon name="dumbbell" />
          </div>
          No workout in progress.
        </div>
        <Link href="/today" className="btn" data-testid="workout-today-link">
          Back to today
        </Link>
      </Shell>
    );
  }

  /** The row's Stop and the sheet's Stop agree because both read this. */
  const timingSetId = work === null ? null : (running?.setId ?? null);

  /** The workout as it is performed: supersets and circuits as single blocks. */
  const blocks = blocksFor({ session: active, plan });

  // Read out here because `card` is a declaration, and TypeScript will not carry
  // the null check above into a function it cannot see the call sites of.
  const activeSession = active;

  const totalSets = active.exerciseLogs.reduce((n, log) => n + log.setLogs.length, 0);
  const doneSets = completedSetCount(active);
  const exercisesDone = active.exerciseLogs.filter(
    (log) => log.setLogs.length > 0 && log.setLogs.every((set) => set.completed),
  ).length;
  const allDone =
    active.exerciseLogs.length > 0 && exercisesDone === active.exerciseLogs.length;

  /**
   * The day's name, when the workout is the plan's. A freestyle or resumed
   * session whose day the snapshot no longer carries is simply a workout.
   */
  const title =
    plan !== null &&
    active.workoutDayId !== null &&
    plan.workoutDayId === active.workoutDayId
      ? (plan.name ?? "Workout")
      : "Workout";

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
      plan,
      defaultRestSeconds: snapshot?.preferences.restTimerDefaultSeconds ?? 120,
    })?.exerciseLogId ?? null;

  function openAbandon(): void {
    openSheet(
      (close) => (
        <AbandonConfirm session={activeSession} engine={engine} db={db} close={close} />
      ),
      { kind: "center" },
    );
  }

  function openFinish(): void {
    finishSheet.current = openSheet(finishBody.current, { kind: "center" });
  }

  function card(entry: WorkoutEntry, next: WorkoutEntry | null, joined: boolean) {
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
        : `Go to ${next.partnerLabel ?? "the next exercise"} now — ${nameFor(next.log.exerciseId)}`;

    return (
      <ExerciseCard
        key={entry.log.id}
        log={entry.log}
        planned={entry.planned}
        name={exercise?.name ?? "Unnamed exercise"}
        mediaGifPath={exercise?.mediaGifPath ?? null}
        mediaImagePath={exercise?.mediaImagePath ?? null}
        modality={exercise?.modality ?? "strength"}
        laterality={exercise?.laterality ?? null}
        partnerLabel={entry.partnerLabel}
        cue={cue}
        joinedToPrevious={joined}
        sessionId={activeSession.id}
        exerciseNames={snapshot?.exerciseNames ?? []}
        plan={plan}
        ops={ops}
        unitSystem={unitSystem}
        unit={unit}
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
    <main className="page">
      <div className="hdr workhdr">
        <button
          type="button"
          className="iconbtn"
          aria-label="Abandon workout"
          data-testid="abandon-workout"
          onClick={openAbandon}
        >
          <Icon name="xmark" />
        </button>
        <div className="workhdr-mid">
          <div className="workhdr-t" data-testid="workout-title">
            {title}
          </div>
          <div className="sub">
            <Elapsed startedAt={active.startedAt} /> · {doneSets}/{totalSets} sets
          </div>
        </div>
        <button
          type="button"
          className="iconbtn acc"
          aria-label="Finish workout"
          data-testid="finish-workout"
          onClick={openFinish}
        >
          <Icon name="check" />
        </button>
      </div>
      <div className="wprog">
        <i
          style={{ width: `${totalSets === 0 ? 0 : (doneSets / totalSets) * 100}%` }}
        />
      </div>

      <FailedOperations sessionId={activeSession.id} ops={ops} />

      <TimerBar
        session={active}
        plan={plan}
        defaultRestSeconds={snapshot?.preferences.restTimerDefaultSeconds ?? 120}
      />

      {wakeLock.supported ? (
        <div className="row" style={{ marginBottom: 14 }}>
          <Button
            size="sm"
            variant="ghost"
            icon={wakeLockWanted ? "sun" : "moon"}
            data-testid="wake-lock-toggle"
            aria-pressed={wakeLockWanted}
            onClick={() => setWakeLockChoice(!wakeLockWanted)}
          >
            {wakeLockWanted ? "Screen stays awake" : "Screen may sleep"}
          </Button>
        </div>
      ) : null}

      <ol data-testid="workout-exercise-list">
        {blocks.map((block) =>
          block.group === null ? (
            block.entries.map((entry) => card(entry, null, false))
          ) : (
            <li
              key={block.key}
              className="ss-card exblock"
              data-testid={`group-${block.group.id}`}
            >
              {/*
                What the group IS, said once above its partners rather than
                repeated on each. A superset is one thing the user walks
                through, and its rounds belong to the whole of it.
              */}
              <div className="ss-hd">
                <Icon name="link" />
                <span data-testid={`group-label-${block.group.id}`}>{block.label}</span>
                {" · "}
                {block.group.kind === "circuit" ? "Circuit" : "Superset"}
                {block.group.rounds === null ? null : ` · ${block.group.rounds} rounds`}
                {" · back-to-back, rest after all"}
              </div>

              <ol>
                {block.entries.map((entry, index) =>
                  card(entry, block.entries[index + 1] ?? null, index > 0),
                )}
              </ol>
            </li>
          ),
        )}
      </ol>

      {/*
        Last on the screen, below the exercises, because that is the order the
        workout happens in. Loud only once every exercise is done; before that
        it is the quiet way out for a workout cut short.
      */}
      <div style={{ height: 10 }} />
      <Button
        variant={allDone ? "primary" : "ghost"}
        className={allDone ? "" : "dim"}
        icon="flag"
        data-testid="finish-workout-bottom"
        onClick={openFinish}
      >
        {allDone
          ? "Finish workout"
          : `Finish workout early · ${exercisesDone}/${active.exerciseLogs.length} exercises`}
      </Button>
      <div style={{ height: 40 }} />
    </main>
  );
}

/**
 * The header's running clock, its own component so the one-second tick
 * redraws a few characters and not the workout.
 */
function Elapsed({ startedAt }: { startedAt: string }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  return (
    <span data-testid="workout-elapsed">
      {formatRest(elapsedSeconds(startedAt, now))}
    </span>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="page">
      <div className="hdr">
        <div>
          <h1>Workout</h1>
        </div>
        <Link href="/today" className="iconbtn" aria-label="Back to today">
          <Icon name="house" />
        </Link>
      </div>
      {children}
    </main>
  );
}
