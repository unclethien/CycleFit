"use client";

import { useEffect, useRef } from "react";
import { flushSync } from "react-dom";

import { Button } from "@/components/nx";

import type { SyncEngine } from "@/lib/offline/sync-engine";
import type { OfflineDb, PendingOp } from "@/lib/offline/db";
import {
  openSheet,
  type SheetHandle,
  type SheetRender,
} from "@/features/ui/sheet-store";
import { BodyweightSheet } from "@/features/workouts/bodyweight-sheet";
import {
  OnSheetClosed,
  pendingSetEdits,
  type PendingSetEdit,
} from "@/features/workouts/pending-set-edits";
import {
  AbandonConfirm,
  FinishSheet,
  type FinishMissRow,
} from "@/features/workouts/finish-workout";
import { WorkoutDaySheet } from "@/features/workouts/workout-day-sheet";
import type { WorkoutDayUnit } from "@/features/workouts/workout-day-sheet";
import { missesIfFinished } from "@/domain/progression/finish-misses";
import { profileToday } from "@/lib/dates/profile-today";
import { hasBodyweightForDate } from "@/lib/workouts/active-session";
import type { WorkoutBlock } from "@/lib/workouts/exercise-groups";
import type { EntryUnit, UnitSystem } from "@/lib/workouts/load-units";
import { setVariantFor } from "@/lib/workouts/modality";
import { plannedExerciseFor } from "@/lib/workouts/planned-exercise";
import type {
  SnapshotActiveSessionPayload,
  SnapshotExerciseNamePayload,
  WorkoutSnapshotPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";
import type { WalkChoice } from "@/lib/workouts/walk-order-storage";
import {
  applyWalkOrder,
  blockSetProgress,
  moveInWalk,
  type FocusChoice,
} from "@/lib/workouts/workout-focus";
import {
  completedSetCount,
  personalRecords,
  volumeKg,
} from "@/lib/workouts/workout-summary";

/**
 * The sheets the logger opens over a workout: the exercise list, the weigh-in
 * and the finish and discard confirmations. The held set's own sheet lives with
 * its clock in `use-work-timer.tsx`.
 *
 * `openSheet` stores the closure it is handed and `<Sheets />` re-runs it only
 * when the store itself changes, so a sheet that must follow the screen is
 * re-registered with `update` whenever what it shows changes.
 */

type Engine = SyncEngine | null;
type Db = OfflineDb | null;

/**
 * The list sheet, kept on the workout as it stands, the way the finish sheet
 * is. Its buttons call through a ref so a tap always acts on the current order,
 * never the one the body was drawn from.
 *
 * Returns the function that opens it.
 */
export function useDaySheet({
  walk,
  blocks,
  walkChoice,
  changeWalk,
  focusIndex,
  activeId,
  nameFor,
  focusUnit,
  chooseUnit,
}: {
  /** The blocks in the order they are walked. */
  walk: readonly WorkoutBlock[];
  /** The blocks in the plan's order. */
  blocks: readonly WorkoutBlock[];
  walkChoice: WalkChoice;
  changeWalk: (next: WalkChoice) => void;
  focusIndex: number;
  activeId: string | null;
  nameFor: (exerciseId: string) => string;
  focusUnit: (index: number) => void;
  chooseUnit: (choice: FocusChoice & { sessionId: string }) => void;
}): () => void {
  const blockKeys = blocks.map((block) => block.key);
  const walkKeys = walk.map((block) => block.key);

  const dayUnits: WorkoutDayUnit[] = walk.map((block, index) => {
    const progress = blockSetProgress(block);
    const skipped = walkChoice.skipped.includes(block.key);

    return {
      id: block.entries[0]!.log.id,
      key: block.key,
      title: block.entries.map((entry) => nameFor(entry.log.exerciseId)).join(" + "),
      kind:
        block.group === null
          ? null
          : `${block.group.kind === "circuit" ? "Circuit" : "Superset"}${
              block.label ? ` ${block.label}` : ""
            }`,
      done: progress.total > 0 && progress.done === progress.total,
      skipped,
      current: index === focusIndex,
      canMoveUp: !skipped && index > 0,
      canMoveDown:
        !skipped &&
        index < walk.length - 1 &&
        !walkChoice.skipped.includes(walkKeys[index + 1]!),
    };
  });

  const dayActions = useRef({
    jump: (_key: string): void => {},
    move: (_key: string, _by: -1 | 1): void => {},
    skip: (_key: string, _skipped: boolean): void => {},
  });

  /**
   * Everything the three actions read, by value. They are rebuilt when it
   * changes rather than after every render.
   *
   * The key must name every value the actions' bodies read, directly or through
   * `focusUnit`, `changeWalk` and `chooseUnit`: those callbacks are not in it, so
   * a new input they come to depend on has to be added here, or the actions keep
   * acting on the render in which it last changed.
   */
  const actionsKey = JSON.stringify([blockKeys, walkChoice, focusIndex, activeId]);
  useEffect(() => {
    dayActions.current = {
      jump: (key) => focusUnit(walkKeys.indexOf(key)),
      move: (key, by) =>
        changeWalk({
          order: moveInWalk(
            applyWalkOrder(blockKeys, walkChoice.order, []),
            key,
            by,
            walkChoice.skipped,
          ),
          skipped: walkChoice.skipped,
        }),
      skip: (key, skip) => {
        const order = applyWalkOrder(blockKeys, walkChoice.order, []);
        const skipped = skip
          ? [...walkChoice.skipped.filter((id) => id !== key), key]
          : walkChoice.skipped.filter((id) => id !== key);

        changeWalk({ order, skipped });

        // Setting aside the exercise on screen sends it to the end of the walk;
        // staying on it would leave the user with no way on but backwards.
        // Whatever now stands at its place is what comes next.
        if (skip && walk[focusIndex]?.key === key) {
          const next = applyWalkOrder(blockKeys, order, skipped)[focusIndex];
          if (next !== undefined && activeId !== null) {
            chooseUnit({ sessionId: activeId, key: next, index: focusIndex });
          }
        }
      },
    };
    // `actionsKey` is the value identity of what the actions close over; the
    // arrays and the walk order itself are rebuilt every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actionsKey]);

  const makeBody: SheetRender = (close) => (
    <WorkoutDaySheet
      units={dayUnits}
      onJump={(key) => {
        close();
        dayActions.current.jump(key);
      }}
      onMove={(key, by) => dayActions.current.move(key, by)}
      onSkip={(key, skip) => dayActions.current.skip(key, skip)}
    />
  );

  const daySheet = useRef<SheetHandle | null>(null);
  const daySummaryKey = JSON.stringify(dayUnits);
  useEffect(() => {
    daySheet.current?.update(makeBody);
    // The units are summarised by value in `daySummaryKey`; `makeBody` is rebuilt
    // every render from them and from stable refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [daySummaryKey]);

  // A list left open by an unmount would sit over whatever screen came next.
  useEffect(() => () => daySheet.current?.close(), []);

  return () => {
    daySheet.current = openSheet(makeBody);
  };
}

/**
 * The weigh-in, asked once per visit and only when today needs one: the
 * workout has bodyweight or assisted sets, and neither the queue nor the
 * snapshot has a measurement for today (`hasBodyweightForDate`). Asked from the
 * screen rather than from the first such row so it comes before the first set,
 * not in the middle of it.
 */
export function useBodyweightPrompt({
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
}: {
  active: SnapshotActiveSessionPayload | null;
  snapshot: WorkoutSnapshotPayload | null;
  ops: PendingOp[];
  plan: SnapshotTodayPlanPayload | null;
  exercisesById: ReadonlyMap<string, SnapshotExerciseNamePayload>;
  isPending: boolean;
  bodyweightKg: number | null;
  unitSystem: UnitSystem;
  engine: Engine;
  db: Db;
}): void {
  const today = profileToday(snapshot?.preferences.timezone);
  const needsBodyweight =
    active !== null &&
    !hasBodyweightForDate(snapshot, ops, today) &&
    active.exerciseLogs.some((log) => {
      const kind = setVariantFor({
        modality: exercisesById.get(log.exerciseId)?.modality ?? "strength",
        assisted: exercisesById.get(log.exerciseId)?.assisted,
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
}

/**
 * The finish sheet, kept on the workout as it stands rather than as it stood.
 *
 * `openSheet` stores the closure it is handed, so the session that closure
 * captured at the tap is the session the summary keeps. Finish tapped in the
 * same moment as Complete captures the set as not yet logged — the row is drawn
 * from the queue read that has not landed yet — and the sheet then goes on
 * reporting "0 sets logged" over a row the screen has already drawn as done. The
 * same freeze covers every later change, including the snapshot refresh that
 * follows a drain.
 *
 * Re-registering the body when the numbers change is what makes the sheet
 * follow the screen. It keeps its own state across the swap — the two answers,
 * the note, and the clock it stopped when it opened — because neither the
 * element's type nor its place in the stack changes.
 *
 * The records are read off the same session, so the PR tile cannot claim a
 * record for a set the count beside it does not include.
 *
 * Returns the function that opens it.
 */
export function useFinishSheet({
  active,
  plan,
  nameFor,
  unit,
  zone,
  engine,
  db,
}: {
  active: SnapshotActiveSessionPayload | null;
  plan: SnapshotTodayPlanPayload | null;
  nameFor: (exerciseId: string) => string;
  unit: EntryUnit;
  zone: string | null;
  engine: Engine;
  db: Db;
}): () => void {
  const finishRecords =
    active === null
      ? []
      : personalRecords({
          session: active,
          plannedFor: (log) => plannedExerciseFor(plan, log),
          nameFor: (log) => nameFor(log.exerciseId),
        });

  // Read through the engine's own grading, so the sheet names exactly the
  // exercises the finished workout will be scored a miss on.
  const finishMisses: FinishMissRow[] =
    active === null
      ? []
      : missesIfFinished({
          logs: active.exerciseLogs,
          strategyOf: (log) =>
            plannedExerciseFor(plan, log)?.progressionStrategy ?? null,
          performedBefore: (log) =>
            plannedExerciseFor(plan, log)?.previousPerformance != null,
        }).map((miss) => ({
          exerciseId: miss.exerciseId,
          name: nameFor(miss.exerciseId),
          effect: miss.effect,
        }));

  const makeBody: SheetRender = (close) =>
    active === null ? null : (
      <FinishSheet
        session={active}
        records={finishRecords}
        misses={finishMisses}
        unit={unit}
        zone={zone}
        engine={engine}
        db={db}
        close={close}
      />
    );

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
          finishMisses.map((miss) => `${miss.exerciseId}:${miss.effect}`).join(","),
        ].join("|");

  const finishSheet = useRef<SheetHandle | null>(null);
  useEffect(() => {
    if (finishSummaryKey === null) return;
    finishSheet.current?.update(makeBody);
    // `finishSummaryKey` is the value identity of what the body shows; `makeBody`
    // is rebuilt every render and the one from the render that changed the key is
    // the one the sheet takes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finishSummaryKey]);

  // The body from the latest render, for a sheet opened after an await: a
  // correction applied on the way to Finish has changed the numbers since the
  // tap, and the body captured then would show the workout without it.
  const latestBody = useRef(makeBody);
  useEffect(() => {
    latestBody.current = makeBody;
  });

  return () =>
    afterPendingSetEdits(() => {
      finishSheet.current = openSheet(latestBody.current, { kind: "center" });
    });
}

/**
 * Runs `go` once every pending correction is applied or discarded, and not at
 * all when the lifter backs out. With nothing pending it runs `go` at once, in
 * the same tap, so the exit opens exactly as it always has.
 */
export function afterPendingSetEdits(go: () => void): void {
  if (pendingSetEdits().length === 0) {
    go();
    return;
  }
  void settlePendingSetEdits().then((settled) => {
    if (settled) go();
  });
}

/**
 * Asks about the corrections typed into done sets and not yet applied, before
 * an exit that would drop them: Finish, Abandon, and leaving for Today.
 *
 * Resolves true once each one is applied or discarded, so the exit can go on;
 * false when the lifter backed out (closed the question, or answered a
 * slipped-digit check with "Change it"), so the exit stays shut and the
 * correction stays on screen. With nothing pending it resolves true at once,
 * without a question.
 *
 * Apply goes through each row's own path, one after another, so a second
 * correction is not stored while the first one's question is still open.
 */
export function settlePendingSetEdits(): Promise<boolean> {
  const pending = pendingSetEdits();
  if (pending.length === 0) return Promise.resolve(true);

  return new Promise((resolve) => {
    // Set before the question closes itself, so its own close is not read as
    // backing out.
    let answered = false;

    openSheet(
      (close) => (
        <PendingEditsQuestion
          edits={pending}
          onClosed={() => {
            if (!answered) resolve(false);
          }}
          onApply={() => {
            answered = true;
            // Closed at once, so focus is back on the exit that asked before a
            // row's slipped-digit check opens: that check hands focus back to
            // whatever held it when it opened.
            flushSync(close);
            void (async () => {
              for (const edit of pending) {
                if (!(await edit.apply())) {
                  resolve(false);
                  return;
                }
              }
              resolve(true);
            })();
          }}
          onDiscard={() => {
            answered = true;
            close();
            for (const edit of pending) edit.discard();
            resolve(true);
          }}
        />
      ),
      { kind: "center" },
    );
  });
}

function PendingEditsQuestion({
  edits,
  onApply,
  onDiscard,
  onClosed,
}: {
  edits: readonly PendingSetEdit[];
  onApply: () => void;
  onDiscard: () => void;
  onClosed: () => void;
}) {
  const several = edits.length > 1;

  return (
    <div className="grid gap-4" data-testid="pending-edits">
      <div className="grid gap-2">
        <h3>
          {several
            ? `Apply your changes to ${String(edits.length)} sets?`
            : `Apply your change to ${edits[0]!.label}?`}
        </h3>
        {several ? (
          <ul
            className="grid gap-1 text-[length:var(--nx-fs-secondary)] text-nx-muted"
            data-testid="pending-edits-list"
          >
            {edits.map((edit) => (
              <li key={edit.setId}>
                {edit.label.charAt(0).toUpperCase() + edit.label.slice(1)}
              </li>
            ))}
          </ul>
        ) : null}
        <p className="text-[length:var(--nx-fs-secondary)] leading-normal text-nx-muted">
          {several
            ? "You typed these but did not apply them. Discard keeps what the sets already hold."
            : "You typed this but did not apply it. Discard keeps what the set already holds."}
        </p>
      </div>
      <div className="grid gap-2">
        <Button
          variant="primary"
          className="w-full"
          data-autofocus
          data-testid="pending-edits-apply"
          onClick={onApply}
        >
          Apply
        </Button>
        <Button
          variant="ghost"
          className="w-full"
          data-testid="pending-edits-discard"
          onClick={onDiscard}
        >
          Discard
        </Button>
      </div>
      <OnSheetClosed onClosed={onClosed} />
    </div>
  );
}

/**
 * The discard or abandon confirmation. It needs no re-registering: it reads the
 * session id and whether anything is logged, and neither can change while the
 * confirmation is open.
 */
export function openAbandonSheet({
  session,
  discard,
  engine,
  db,
}: {
  session: SnapshotActiveSessionPayload;
  discard: boolean;
  engine: Engine;
  db: Db;
}): void {
  openSheet(
    (close) => (
      <AbandonConfirm
        session={session}
        engine={engine}
        db={db}
        close={close}
        discard={discard}
      />
    ),
    { kind: "center" },
  );
}
