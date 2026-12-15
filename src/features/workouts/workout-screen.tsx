"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Icon } from "@/components/icon";
import { Button } from "@/components/nx";
import { useAccount } from "@/features/auth/account-provider";
import { useSyncHandles } from "@/features/offline/sync-engine-provider";
import { PlannedToday, startablePlan } from "@/features/today/workout-card";
import { FailedOperations } from "@/features/workouts/failed-operations";
import { pendingSetEdits } from "@/features/workouts/pending-set-edits";
import { StartBriefing } from "@/features/workouts/start-briefing";
import { revealUnit } from "@/features/workouts/reveal-unit";
import { TimerBar } from "@/features/workouts/timer-bar";
import { useActiveSession } from "@/features/workouts/use-active-session";
import { useStructuralSharing } from "@/features/workouts/use-structural-sharing";
import { useWakeLock } from "@/features/workouts/use-wake-lock";
import { useWalkOrder } from "@/features/workouts/use-walk-order";
import { useWorkTimer } from "@/features/workouts/use-work-timer";
import {
  afterPendingSetEdits,
  useBodyweightPrompt,
  useDaySheet,
  useFinishSheet,
} from "@/features/workouts/use-workout-sheets";
import { WorkoutExerciseList } from "@/features/workouts/workout-exercise-list";
import { WorkoutFocusControls } from "@/features/workouts/workout-focus-controls";
import { WorkoutHeader } from "@/features/workouts/workout-header";
import { resolveKnownBodyweightKg } from "@/lib/workouts/active-session";
import { blocksFor, type WorkoutBlock } from "@/lib/workouts/exercise-groups";
import { entryUnitFor } from "@/lib/workouts/load-units";
import { sessionPlanFor } from "@/lib/workouts/planned-exercise";
import type { SnapshotExerciseNamePayload } from "@/lib/workouts/snapshot";
import { restAnchorFor } from "@/lib/workouts/rest-timer";
import {
  applyWalkOrder,
  currentEntryLogId,
  focusPosition,
  resolveFocusIndex,
  type FocusChoice,
} from "@/lib/workouts/workout-focus";
import { setTally } from "@/lib/workouts/workout-summary";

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
 *
 * The header is `workout-header.tsx`, the boxes `workout-exercise-list.tsx`, the
 * held set's clock `use-work-timer.tsx` and the other sheets
 * `use-workout-sheets.tsx`; this file holds what ties them to one workout.
 */

const NO_BLOCKS: WorkoutBlock[] = [];
const NO_EXERCISE_NAMES: SnapshotExerciseNamePayload[] = [];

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
        <p className="text-[length:var(--nx-fs-secondary)] text-nx-muted">
          {account.status === "checking" ? "Loading…" : "Sign in to see your workout."}
        </p>
      </Shell>
    );
  }

  return <ActiveWorkout />;
}

function ActiveWorkout() {
  const { engine, db } = useSyncHandles();
  const { session: active, snapshot, ops, completion, isPending } = useActiveSession();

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
  const bodyweightKg = resolveKnownBodyweightKg(snapshot, ops);
  const todayPlan = snapshot?.todayPlan ?? null;

  /**
   * Rebuilt only when the session or the plan moves, and then folded onto the
   * last answer. A resumed workout's plan is re-derived from its frozen context
   * as new objects every time, so without the fold every card would be handed a
   * different `planned` after any tap and the memoized cards could never skip.
   */
  const plan = useStructuralSharing(
    useMemo(() => sessionPlanFor(active, todayPlan), [active, todayPlan]),
  );

  /** The workout as it is performed: supersets and circuits as single blocks. */
  const blocks = useStructuralSharing(
    useMemo(
      () => (active === null ? NO_BLOCKS : blocksFor({ session: active, plan })),
      [active, plan],
    ),
  );

  /**
   * One unit at a time, with the whole session one tap away in the list.
   *
   * The choice is UI state and deliberately nothing more — no column, no
   * operation, no queue entry. A reload landing back on the first unfinished
   * unit is the right answer and costs nothing, and a workout is the last place
   * to introduce a write that exists only to remember where someone was
   * looking.
   */
  const [chosen, setChosen] = useState<(FocusChoice & { sessionId: string }) | null>(
    null,
  );

  const activeId = active?.id ?? null;

  /**
   * The order the units are walked in. Only the walk follows it: the cards
   * below stay in the plan's order and merely take turns being visible, so a
   * reorder remounts nothing and a half-typed set survives it.
   */
  const { choice: walkChoice, change: changeWalk } = useWalkOrder(activeId);
  const walk = useMemo(() => {
    const walkKeys = applyWalkOrder(
      blocks.map((block) => block.key),
      walkChoice.order,
      walkChoice.skipped,
    );
    const blocksByKey = new Map(blocks.map((block) => [block.key, block]));
    return walkKeys.flatMap((key) => blocksByKey.get(key) ?? []);
  }, [blocks, walkChoice]);

  const forThisSession =
    chosen !== null && chosen.sessionId === activeId ? chosen : null;
  const focusIndex = resolveFocusIndex(walk, forThisSession);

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
  if (activeId !== null && walk.length > 0 && forThisSession === null) {
    setChosen({ sessionId: activeId, key: walk[focusIndex]!.key, index: focusIndex });
  }

  const focusUnit = useCallback(
    (index: number): void => {
      const block = walk[index];
      if (block === undefined || activeId === null) return;
      setChosen({ sessionId: activeId, key: block.key, index });
    },
    [walk, activeId],
  );

  /**
   * When the unit on screen changes, whichever way (Next, Previous, the foot of
   * a finished card, the list sheet), the screen follows it: the new unit's head
   * scrolls under the header and takes focus. The first unit of a workout is
   * where the screen starts and is not moved to.
   */
  const logger = useRef<HTMLElement>(null);
  /** The link clicked again once its corrections are settled, let through once. */
  const settledLink = useRef<HTMLAnchorElement | null>(null);
  const shownSession = forThisSession?.sessionId ?? null;
  const shownKey = forThisSession?.key ?? null;
  const lastShown = useRef<{ session: string; key: string } | null>(null);
  useEffect(() => {
    const previous = lastShown.current;
    lastShown.current =
      shownSession === null || shownKey === null
        ? null
        : { session: shownSession, key: shownKey };
    if (
      previous === null ||
      lastShown.current === null ||
      previous.session !== lastShown.current.session ||
      previous.key === lastShown.current.key
    )
      return;
    if (logger.current !== null) revealUnit(logger.current);
  }, [shownSession, shownKey]);

  /** Built once rather than scanned per card, and read for three fields each. */
  const exerciseNames = snapshot?.exerciseNames ?? NO_EXERCISE_NAMES;
  const exercisesById = useMemo(
    () => new Map(exerciseNames.map((row) => [row.id, row])),
    [exerciseNames],
  );
  const nameFor = useCallback(
    (exerciseId: string): string =>
      exercisesById.get(exerciseId)?.name ?? "Unnamed exercise",
    [exercisesById],
  );

  const openList = useDaySheet({
    walk,
    blocks,
    walkChoice,
    changeWalk,
    focusIndex,
    activeId,
    nameFor,
    focusUnit,
    chooseUnit: setChosen,
  });

  const { stopped, timingSetId, startWork, stopWork } = useWorkTimer({
    active,
    plan,
    exercisesById,
  });

  useBodyweightPrompt({
    active,
    snapshot,
    ops,
    plan,
    exercisesById,
    isPending,
    bodyweightKg,
    unitSystem,
    engine,
    db,
  });

  const openFinish = useFinishSheet({
    active,
    plan,
    nameFor,
    unit,
    zone: snapshot?.preferences.timezone ?? null,
    engine,
    db,
  });

  if (isPending) {
    return (
      <Shell>
        <p className="text-[length:var(--nx-fs-secondary)] text-nx-muted">
          Loading your workout…
        </p>
      </Shell>
    );
  }

  if (active === null) {
    // A day to start gets the whole screen as a briefing; every other day
    // (rest, done, nothing planned, a cycle not begun) is the shared chooser.
    const startable = startablePlan(snapshot, completion);
    if (startable !== null) {
      return <StartBriefing plan={startable} snapshot={snapshot} ops={ops} />;
    }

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
          and it answers every day that is not a workout to start: a rest day,
          a completed day, a cycle not begun, and nothing planned at all. A
          startable day is the briefing above, which starts through the same
          `useStartToday` as Today's card, so the two entry points cannot drift
          into two start paths. Both take the snapshot this screen already
          resolved — asking for it a second time from inside a branch gated on
          that same answer never settles.

          The testid stays on the wrapper: what these tests are really asserting
          is that the logger has no session under way, and that is still exactly
          what this branch means.
        */}
        <div data-testid="workout-none">
          <PlannedToday snapshot={snapshot} completion={completion} />
        </div>
      </Shell>
    );
  }

  /** One unit at a time, which is meaningless with a single unit. */
  const focused = blocks.length > 1;

  // Sets, not rows: a one-sided set's two sides are one set (`setTally`).
  const { done: doneSets, total: totalSets } = setTally(active.exerciseLogs);
  const exercisesDone = active.exerciseLogs.filter(
    (log) => log.setLogs.length > 0 && log.setLogs.every((set) => set.completed),
  ).length;
  const allDone =
    active.exerciseLogs.length > 0 && exercisesDone === active.exerciseLogs.length;
  /**
   * The last unit's card holds Finish workout once it is done, which with
   * every set in is whenever that unit is on screen. One loud Finish is
   * enough, so the bottom one steps back while the card's shows.
   */
  const cardHoldsFinish = allDone && (!focused || focusIndex === walk.length - 1);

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
   * The exercise being worked: the first unit with a set still to do, counted
   * from the unit on screen when one unit is, and inside it the partner whose
   * turn it is. Only it opens a row on its own; every other card waits for a
   * tap, so the screen never shows two places to type.
   */
  const currentLogId =
    walk
      .slice(focused ? focusIndex : 0)
      .map(currentEntryLogId)
      .find((id) => id !== null) ?? null;

  return (
    <main
      ref={logger}
      className="nx-page nx-workout"
      onClickCapture={(event) => {
        // Leaving for Today keeps the workout open but drops a correction
        // typed into a done set, so a link out asks about it first. Only an
        // in-app link is held; a modified click opens a new tab and loses
        // nothing here.
        const link = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
        if (link !== null && settledLink.current === link) {
          settledLink.current = null;
          return;
        }
        if (pendingSetEdits().length === 0) return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (!link?.getAttribute("href")?.startsWith("/")) return;
        event.preventDefault();
        event.stopPropagation();
        // Once settled, the same link is clicked again, so it navigates as
        // it always does. That click is let through once by name rather than
        // by an empty list: a row whose queue re-read failed can still look
        // pending, and asking again would only queue the correction twice.
        afterPendingSetEdits(() => {
          if (!link.isConnected) return;
          settledLink.current = link;
          link.click();
          settledLink.current = null;
        });
      }}
    >
      <WorkoutHeader
        session={active}
        plan={plan}
        todayPlan={snapshot?.todayPlan ?? null}
        ops={ops}
        doneSets={doneSets}
        totalSets={totalSets}
        onFinish={openFinish}
      />

      <TimerBar
        session={active}
        plan={plan}
        defaultRestSeconds={snapshot?.preferences.restTimerDefaultSeconds ?? 120}
      />

      {/*
        Offered only where there is a choice to make. One unit IS the whole
        workout, and a bar to walk between units over it would be a control
        for a decision that does not exist.
      */}
      {focused ? (
        <WorkoutFocusControls
          position={focusPosition(walk[focusIndex]!, focusIndex, walk.length)}
          hasPrevious={focusIndex > 0}
          hasNext={focusIndex < walk.length - 1}
          onPrevious={() => focusUnit(focusIndex - 1)}
          onNext={() => focusUnit(focusIndex + 1)}
          onList={openList}
        />
      ) : null}

      <WorkoutExerciseList
        blocks={blocks}
        walk={walk}
        focused={focused}
        focusIndex={focusIndex}
        onFocusUnit={focusUnit}
        currentLogId={currentLogId}
        anchorLogId={anchorLogId}
        sessionId={active.id}
        exercisesById={exercisesById}
        exerciseNames={exerciseNames}
        plan={plan}
        unitSystem={unitSystem}
        unit={unit}
        bodyweightKg={bodyweightKg}
        timingSetId={timingSetId}
        stoppedWork={stopped}
        onStartWork={startWork}
        onStopWork={stopWork}
        onFinish={openFinish}
        nameFor={nameFor}
      />

      {/*
        Last on the screen, below the exercises, because that is the order the
        workout happens in. Loud only once every exercise is done, and only
        while the last card is not already showing Finish workout; before that
        it is the quiet way out for a workout cut short. The screen's one other
        setting sits beside it, where it is found and then left alone.
      */}
      <div className="nx-workout-end">
        <Button
          variant={allDone && !cardHoldsFinish ? "primary" : "plain"}
          icon="flag"
          className="w-full"
          data-testid="finish-workout-bottom"
          onClick={openFinish}
        >
          {allDone ? "Finish workout" : "Finish workout early"}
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
        {/*
          The tab bar is hidden while a workout is open, so this is the plain
          way to look at something else. The workout stays open, and Today and the
          bar both offer to resume it.
        */}
        <Link
          href="/today"
          className="nx-btn"
          data-variant="ghost"
          data-size="sm"
          data-testid="leave-workout"
        >
          <Icon name="house" />
          <span>Back to Today</span>
        </Link>
      </div>
    </main>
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
