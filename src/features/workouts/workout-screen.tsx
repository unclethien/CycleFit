"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { Icon } from "@/components/icon";
import { Button } from "@/components/nx";
import { useAccount } from "@/features/auth/account-provider";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import {
  openSheet,
  type SheetHandle,
  type SheetRender,
} from "@/features/ui/sheet-store";
import { PlannedToday } from "@/features/today/workout-card";
import { BodyweightSheet } from "@/features/workouts/bodyweight-sheet";
import { ExerciseCard } from "@/features/workouts/exercise-card";
import { FailedOperations } from "@/features/workouts/failed-operations";
import { AbandonConfirm, FinishSheet } from "@/features/workouts/finish-workout";
import type { StoppedWork } from "@/features/workouts/set-row";
import { TimerBar } from "@/features/workouts/timer-bar";
import { useActiveSession } from "@/features/workouts/use-active-session";
import { useWakeLock } from "@/features/workouts/use-wake-lock";
import {
  WorkoutFocusControls,
  type WorkoutView,
} from "@/features/workouts/workout-focus-controls";
import { WorkTimerSheet } from "@/features/workouts/work-timer";
import {
  deferredSlotIdsOf,
  timeBudgetOf,
} from "@/domain/workouts/session-start-context";
import { planWeeks } from "@/lib/cycles/cycle-length";
import { todayLocalDate } from "@/lib/dates/local-date";
import type { PendingOp } from "@/lib/offline/db";
import {
  hasBodyweightForDate,
  resolveKnownBodyweightKg,
} from "@/lib/workouts/active-session";
import { blocksFor, type WorkoutEntry } from "@/lib/workouts/exercise-groups";
import { entryUnitFor } from "@/lib/workouts/load-units";
import { setVariantFor } from "@/lib/workouts/modality";
import { plannedExerciseFor, sessionPlanFor } from "@/lib/workouts/planned-exercise";
import { formatRest, restAnchorFor } from "@/lib/workouts/rest-timer";
import { cycleDayCountOf } from "@/lib/workouts/snapshot";
import { durationFrom } from "@/lib/workouts/work-timer";
import {
  blockSetProgress,
  focusPositionLabel,
  resolveFocusIndex,
  type FocusChoice,
} from "@/lib/workouts/workout-focus";
import {
  completedSetCount,
  elapsedSeconds,
  personalRecords,
  volumeKg,
} from "@/lib/workouts/workout-summary";

/**
 * The logger: the workout being performed, read entirely from this device.
 *
 * The screen is a log that fills in. A sticky header carries the day, how many
 * sets are in against how many are planned, the clock, and where today sits in
 * the cycle; below it one box per exercise, the one being worked open and the
 * finished ones folded to a line; the rest docks above the tab bar; and what
 * interrupts a set — a held set's clock, a weigh-in, the finish — arrives as a
 * sheet.
 *
 * Everything comes from the Dexie snapshot and the queue, read together
 * (OFFLINE_SYNC.md §2). Nothing waits on a network, including the unit a load
 * is shown in — that arrives in the snapshot for exactly this reason.
 */

export function WorkoutScreen() {
  /**
   * Whose workout, from the document's account — the owner every screen
   * follows (src/lib/auth/account-state.ts).
   *
   * Offline it is the owner this device knows. The session endpoint is never
   * SW-cached (src/app/sw.ts) and the token is httpOnly, so a force-quit into
   * airplane mode cannot verify who is signed in — and the queue is one
   * database per user, so without an id there is nothing to open. The accepted
   * trade is that offline, "signed in" means "this device was last used by
   * this person"; anything reaching the server still carries the real session
   * cookie, and a stale one lands on the reauth-required path.
   *
   * The account has that owner from its first client render, before any
   * answer, so a cold start's first paint already opens the workout.
   */
  const account = useAccount();

  if (account.ownerId === null) {
    return (
      <Shell>
        <p className="text-[15px] text-nx-muted">
          {account.status === "checking" ? "Loading…" : "Sign in to see your workout."}
        </p>
      </Shell>
    );
  }

  return <ActiveWorkout />;
}

function ActiveWorkout() {
  const { engine, db, state: syncState } = useSyncEngine();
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
   * the cell that is already on the row.
   *
   * One timer at a time, for the whole screen, because a person performs one
   * set at a time. Starting a second replaces the first rather than running
   * two clocks that disagree about what is happening.
   *
   * The stop is kept rather than pushed, because the row owns its own draft —
   * a cardio set records distance, speed and incline beside the duration, so
   * the sheet filling in a payload directly would either drop those or fork the
   * write path the row already owns. The row reads the stop and seeds its
   * duration cell from it.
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
  const plan = sessionPlanFor(active, snapshot?.todayPlan ?? null);

  /** The workout as it is performed: supersets and circuits as single blocks. */
  const blocks = active === null ? [] : blocksFor({ session: active, plan });

  /**
   * One unit at a time, with the whole session one tap away.
   *
   * The choice is UI state and deliberately nothing more — no column, no
   * operation, no queue entry. A reload landing back on the first unfinished
   * unit is the right answer and costs nothing, and a workout is the last place
   * to introduce a write that exists only to remember where someone was
   * looking.
   */
  const [view, setView] = useState<WorkoutView>("focus");
  const [chosen, setChosen] = useState<(FocusChoice & { sessionId: string }) | null>(
    null,
  );

  const activeId = active?.id ?? null;
  const forThisSession =
    chosen !== null && chosen.sessionId === activeId ? chosen : null;
  const focusIndex = resolveFocusIndex(blocks, forThisSession);

  /**
   * Seeded once per workout, during render, and then left alone.
   *
   * Derived fresh every render instead, the "first unfinished unit" rule would
   * become auto-advance: completing the last set of a unit would move the
   * screen off it, out from under a correction the user was in the middle of
   * making. Storing it makes the rule what it says it is — where a fresh mount
   * STARTS. Adjusted during render rather than in an effect for the reason the
   * session hook gives at length: an effect would commit one frame of the wrong
   * unit first.
   */
  if (activeId !== null && blocks.length > 0 && forThisSession === null) {
    setChosen({ sessionId: activeId, key: blocks[focusIndex]!.key, index: focusIndex });
  }

  /**
   * Bumped when the overview's own control is about to vanish under the tap
   * that used it, so the bar can take the keyboard focus it leaves behind.
   */
  const [returnFocus, setReturnFocus] = useState(0);

  function focusUnit(index: number): void {
    const block = blocks[index];
    if (block === undefined || activeId === null) return;
    setChosen({ sessionId: activeId, key: block.key, index });
  }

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
          targetSeconds: runningLog.targetSnapshot
            ? (runningLog.targetSnapshot.sets.find(
                (set) =>
                  set.setNumber === timedSet.setNumber && set.side === timedSet.side,
              )?.values.durationSeconds ?? null)
            : (plannedExerciseFor(plan, runningLog)?.targetDurationSeconds ?? null),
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
      // No heading to be named after: the label it opens with names it.
      { kind: "center", locked: true, title: `Working — ${work.exerciseName}` },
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
        <p className="text-[15px] text-nx-muted">Loading your workout…</p>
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
        {/*
          The Start tab lands here, so this is the chooser, not a dead end.
          `PlannedToday` is the surface Today draws below its own session check,
          and it already answers every case this screen has to: a planned day
          with its durable start, a rest day, a completed day, and nothing
          planned at all. Reused rather than restated so the two entry points
          cannot drift into disagreeing about what today is, or into two start
          paths with one set of duplicate guards between them. It takes the
          snapshot this screen already resolved — asking for it a second time
          from inside a branch gated on that same answer never settles.

          The testid stays on the wrapper: what these tests are really asserting
          is that the logger has no session under way, and that is still exactly
          what this branch means.
        */}
        <div data-testid="workout-none">
          <PlannedToday snapshot={snapshot} />
        </div>
      </Shell>
    );
  }

  /** The row's Stop and the sheet's Stop agree because both read this. */
  const timingSetId = work === null ? null : (running?.setId ?? null);

  // Read out here because `card` is a declaration, and TypeScript will not carry
  // the null check above into a function it cannot see the call sites of.
  const activeSession = active;

  /** Focused mode is the default, and is meaningless with a single unit. */
  const focused = view === "focus" && blocks.length > 1;

  /**
   * The accepted shorter version, if this workout is one.
   *
   * Read from the frozen start context rather than inferred from a log count:
   * "the user asked for a 25-minute version" and "the user stopped early" are
   * different facts, and only the context can tell them apart.
   */
  const timeBudget = timeBudgetOf(active.startContext);
  const deferredCount = deferredSlotIdsOf(active.startContext).length;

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
   * Where today sits in the cycle, from the snapshot's own plan and only when
   * this workout is that plan's day. Not from `plan`: a session with a frozen
   * start context rebuilds its plan at offset zero, which would put every
   * resumed workout on day one.
   */
  const todayPlan = snapshot?.todayPlan ?? null;
  const cycleDay =
    todayPlan !== null &&
    active.workoutDayId !== null &&
    todayPlan.workoutDayId === active.workoutDayId
      ? { offset: todayPlan.dayOffset, days: cycleDayCountOf(todayPlan) }
      : null;

  /**
   * The exercise the most recently completed set belongs to, which is where the
   * "go to the next partner" cue goes.
   *
   * Reusing the rest timer's own anchor rather than deciding separately what
   * "just finished" means — two answers to that question would eventually
   * disagree, and this one is already the definition the rest is measured from.
   * The cue itself stays OFF the timer: it belongs on the card the user is
   * looking at, not in a bar that is counting.
   */
  const anchorLogId =
    restAnchorFor({
      session: active,
      plan,
      defaultRestSeconds: snapshot?.preferences.restTimerDefaultSeconds ?? 120,
    })?.exerciseLogId ?? null;

  /**
   * The exercise being worked: the first with a set still to do, counted from
   * the unit on screen when one unit is. Only it opens a row on its own; every
   * other card waits for a tap, so the screen never shows two places to type.
   */
  const currentLogId =
    blocks
      .slice(focused ? focusIndex : 0)
      .flatMap((block) => block.entries)
      .find((entry) => entry.log.setLogs.some((set) => !set.completed))?.log.id ?? null;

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

  function card(
    entry: WorkoutEntry,
    next: WorkoutEntry | null,
    joined: boolean,
    /** Only an ungrouped block is its own row; a group's wrapper carries these. */
    unitOptions: { hidden?: boolean; onFocusUnit?: (() => void) | null } = {},
  ) {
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
        unitHidden={unitOptions.hidden ?? false}
        onFocusUnit={unitOptions.onFocusUnit ?? null}
        current={entry.log.id === currentLogId}
        log={entry.log}
        planned={entry.planned}
        name={exercise?.name ?? "Unnamed exercise"}
        mediaGifPath={exercise?.mediaGifPath ?? null}
        mediaImagePath={exercise?.mediaImagePath ?? null}
        demoVideos={exercise?.demoVideos ?? []}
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

  const syncLabel = syncLabelFor({
    reachable: syncState.reachable,
    queuedSets: queuedSetCount(ops, active.id),
  });

  return (
    <main className="nx-page nx-workout">
      <header className="nx-workhdr" data-testid="workout-header">
        <div className="nx-workhdr-bar">
          <button
            type="button"
            className="nx-iconbtn"
            aria-label="Abandon workout"
            data-testid="abandon-workout"
            onClick={openAbandon}
          >
            <Icon name="xmark" />
          </button>
          <div className="nx-workhdr-title">
            <h1 data-testid="workout-title">{title}</h1>
            {/* A label on a bare span is not read; the words ride beside the figure. */}
            <span className="nx-count tabular-nums">
              <span aria-hidden="true">
                {doneSets} / {totalSets}
              </span>
              <span className="sr-only">
                {doneSets} of {totalSets} sets done
              </span>
            </span>
          </div>
          <Elapsed startedAt={active.startedAt} />
          <button
            type="button"
            className="nx-iconbtn"
            data-variant="go"
            aria-label="Finish workout"
            data-testid="finish-workout"
            onClick={openFinish}
          >
            <Icon name="check" />
          </button>
        </div>

        {/*
          Why this workout is shorter than the plan, said where the progress
          is: without it, a session that logs three of five blocks reads as one
          someone gave up on — including to the person who chose it, an hour and
          a force-quit later.
        */}
        {timeBudget === null ? null : (
          <p className="nx-workhdr-note" data-testid="workout-time-budget">
            {`Shortened to ${String(timeBudget.budgetMinutes)} min · ${String(deferredCount)} ${
              deferredCount === 1 ? "exercise" : "exercises"
            } deferred`}
          </p>
        )}

        {syncLabel === null && cycleDay === null ? null : (
          <div className="nx-workhdr-labels">
            {syncLabel === null ? null : (
              <span
                className="nx-label"
                data-tone={syncState.reachable ? "sending" : "offline"}
                data-testid="workout-sync-label"
              >
                <i aria-hidden="true" />
                {syncLabel}
              </span>
            )}
            {cycleDay === null ? null : (
              <CycleStrip
                dayOffset={cycleDay.offset}
                dayCount={cycleDay.days}
                level={todayLevel(doneSets, totalSets)}
              />
            )}
          </div>
        )}
      </header>

      <FailedOperations sessionId={activeSession.id} ops={ops} />

      <TimerBar
        session={active}
        plan={plan}
        defaultRestSeconds={snapshot?.preferences.restTimerDefaultSeconds ?? 120}
      />

      {/*
        Offered only where there is a choice to make. One unit IS the whole
        workout, and a Focus/Overview switch over it would be a control for a
        decision that does not exist.
      */}
      {blocks.length > 1 ? (
        <WorkoutFocusControls
          view={view}
          onView={setView}
          position={
            view === "overview"
              ? "Whole workout"
              : focusPositionLabel(blocks[focusIndex]!, focusIndex, blocks.length)
          }
          progress={
            view === "overview"
              ? `${doneSets}/${totalSets} sets`
              : `${blockSetProgress(blocks[focusIndex]!).done}/${blockSetProgress(blocks[focusIndex]!).total} sets`
          }
          hasPrevious={view === "focus" && focusIndex > 0}
          hasNext={view === "focus" && focusIndex < blocks.length - 1}
          onPrevious={() => focusUnit(focusIndex - 1)}
          onNext={() => focusUnit(focusIndex + 1)}
          returnFocus={returnFocus}
        />
      ) : null}

      <ol className="nx-exlist" data-testid="workout-exercise-list">
        {blocks.map((block, index) => {
          /**
           * Every unit stays mounted in both views; only its visibility moves.
           * `SetRow` holds a load and reps the user has typed but not yet
           * completed in local state, and unmounting a unit to hide it would
           * discard exactly that.
           */
          const unitHidden = focused && index !== focusIndex;
          const pick =
            focused || blocks.length < 2
              ? null
              : () => {
                  focusUnit(index);
                  setView("focus");
                  setReturnFocus((count) => count + 1);
                };

          return block.group === null ? (
            block.entries.map((entry) =>
              card(entry, null, false, { hidden: unitHidden, onFocusUnit: pick }),
            )
          ) : (
            <li
              key={block.key}
              className="nx-group"
              hidden={unitHidden}
              data-testid={`group-${block.group.id}`}
            >
              {/*
                What the group IS, said once above its partners rather than
                repeated on each. A superset is one thing the user walks
                through, and its rounds belong to the whole of it.
              */}
              <div className="nx-group-head">
                <Icon name="link" />
                <p className="nx-group-what">
                  <span data-testid={`group-label-${block.group.id}`}>
                    {block.label}
                  </span>
                  {" · "}
                  {block.group.kind === "circuit" ? "Circuit" : "Superset"}
                  {block.group.rounds === null
                    ? null
                    : ` · ${block.group.rounds} rounds`}
                  {" · back-to-back, rest after all"}
                </p>
                {pick === null ? null : (
                  <button
                    type="button"
                    className="nx-iconbtn"
                    aria-label={`Focus ${block.label ?? "this group"}`}
                    onClick={pick}
                    data-testid={`focus-unit-${block.group.id}`}
                  >
                    <Icon name="chevronRight" />
                  </button>
                )}
              </div>

              <ol className="nx-group-list">
                {block.entries.map((entry, entryIndex) =>
                  card(entry, block.entries[entryIndex + 1] ?? null, entryIndex > 0),
                )}
              </ol>
            </li>
          );
        })}
      </ol>

      {/*
        Last on the screen, below the exercises, because that is the order the
        workout happens in. Loud only once every exercise is done; before that
        it is the quiet way out for a workout cut short. The screen's one other
        setting sits beside it, where it is found and then left alone.
      */}
      <div className="nx-workout-end">
        <Button
          variant={allDone ? "primary" : "plain"}
          icon="flag"
          className="w-full"
          data-testid="finish-workout-bottom"
          onClick={openFinish}
        >
          {allDone
            ? "Finish workout"
            : `Finish workout early · ${exercisesDone}/${active.exerciseLogs.length} exercises`}
        </Button>
        {wakeLock.supported ? (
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
        ) : null}
      </div>
    </main>
  );
}

/**
 * The sets this workout has recorded that are still only on this phone.
 * Parked failures are left out: they have their own surface, which says what
 * went wrong, and counting them here would say they are on their way.
 */
function queuedSetCount(ops: readonly PendingOp[], sessionId: string): number {
  return ops.filter(
    (op) =>
      op.queueGroup === sessionId &&
      op.kind === "complete_set" &&
      op.status !== "failed",
  ).length;
}

/**
 * Said only when it is news: offline, which is when someone wonders whether a
 * set counted, or online with sets still on their way. A settled queue on a
 * connected phone has nothing to report.
 */
function syncLabelFor({
  reachable,
  queuedSets,
}: {
  reachable: boolean;
  queuedSets: number;
}): string | null {
  const sets = queuedSets === 1 ? "1 set" : `${String(queuedSets)} sets`;

  if (!reachable)
    return queuedSets === 0 ? "Offline" : `Offline · ${sets} on this phone`;
  return queuedSets === 0 ? null : `Sending ${sets}`;
}

/** Today's square on the ramp: nothing yet, then a quarter at a time. */
function todayLevel(done: number, total: number): number {
  if (done === 0 || total === 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((done / total) * 4)));
}

/**
 * The cycle as a row of days, one group per plan week: behind, today ringed
 * and filling as its sets go in, and ahead. Days behind are one neutral tone
 * because the snapshot says where the cycle is, not what happened on each day
 * of it, and a green square for a day nobody trained would be a lie. A first
 * cycle's short lead-in week is a group of its own, so every later group is a
 * Monday-to-Sunday week.
 */
function CycleStrip({
  dayOffset,
  dayCount,
  level,
}: {
  dayOffset: number;
  dayCount: number;
  level: number;
}) {
  if (dayOffset < 0 || dayOffset >= dayCount) return null;
  const weekEnds = new Set(planWeeks(dayCount).map((week) => week.last));

  return (
    <span
      className="nx-days"
      role="img"
      aria-label={`Cycle day ${String(dayOffset + 1)} of ${String(dayCount)}`}
      data-testid="workout-cycle-strip"
    >
      {Array.from({ length: dayCount }, (_, day) => (
        <i
          key={day}
          data-day={day < dayOffset ? "past" : day === dayOffset ? "now" : "next"}
          data-level={day === dayOffset ? level : undefined}
          data-week-end={(weekEnds.has(day) && day < dayCount - 1) || undefined}
        />
      ))}
    </span>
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
    <span className="nx-workhdr-clock tabular-nums" data-testid="workout-elapsed">
      {formatRest(elapsedSeconds(startedAt, now))}
    </span>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="nx-page nx-workout">
      <header className="nx-pagehdr">
        <h1>Workout</h1>
        <Link href="/today" className="nx-iconbtn" aria-label="Back to today">
          <Icon name="house" />
        </Link>
      </header>
      <div className="grid gap-3">{children}</div>
    </main>
  );
}
