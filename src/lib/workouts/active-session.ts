/**
 * The workout under way, from server truth plus what has not been sent yet.
 *
 * OFFLINE_SYNC.md §2 is explicit that the snapshot is never the source of truth
 * and is never merged with pending operations for display — the UI reads the
 * queue and the snapshot together at render time. This is that read, in two
 * parts: pick the session that is under way, then fold onto it the set
 * operations the server has not acknowledged.
 *
 * Writing the result into the snapshot instead would be the merge §2 forbids,
 * and it loses data rather than merely bending a rule: a refresh that lands
 * before the queue drains gets `activeSession: null` from a server that has not
 * seen `start_session` yet, and overwrites the workout the user is in the
 * middle of. The queue is the durable record until the drain removes it, so the
 * queue is what fills the gap. Folding here is a read; nothing durable moves.
 *
 * Projecting rather than holding completion in component state is what makes a
 * refresh mid-workout survivable. Once `start_session` has drained the snapshot
 * carries the session, and every set completed since is queued and nothing
 * else — so a resolver that stopped at server truth would redraw completed sets
 * as empty. The user then taps them again, and the second operation carries a
 * new `opId` that the ledger cannot recognise as the same act.
 */
import { sessionSnapshotFrom } from "@/lib/workouts/materialize-session";
import type { PendingOp } from "@/lib/offline/db";
import {
  clearsLoad,
  type OperationOf,
  type SetMeasurementCorrection,
  type SetMeasurements,
} from "@/lib/workouts/operations";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

type ActiveSession = NonNullable<WorkoutSnapshotPayload["activeSession"]>;
type ExerciseLog = ActiveSession["exerciseLogs"][number];
type SetLog = ExerciseLog["setLogs"][number];

export function resolveActiveSession(
  snapshot: WorkoutSnapshotPayload | null,
  pendingOps: PendingOp[],
): ActiveSession | null {
  const base = resolveBaseSession(snapshot, pendingOps);
  if (base === null) return null;

  return projectPendingOps(base, pendingOps);
}

/** A finished workout on today's plan day, and when it ended. */
export type TodayCompletion = {
  sessionId: string;
  endedAt: string;
  /**
   * Still only on this phone. The server has no copy of it yet, so a link into
   * History (a server render) would land on a page that does not exist.
   */
  queued: boolean;
};

/**
 * Whether today's plan day has already been trained, from the queue and the
 * snapshot read together.
 *
 * The snapshot's own `completedToday` is the server's word, and it is only as
 * new as the last refresh: a workout finished a second ago is on this phone and
 * nowhere else, and the cached snapshot still says the day is open. A queued
 * `finish_session` is the newer statement, so it is asked first. Its day comes
 * from the queued `start_session` when the workout began on this device and from
 * the server's active session when it began earlier, which are the only two
 * places the day of a session being finished can still be read.
 *
 * Abandoned workouts do not count: abandoning is the way out of a workout that
 * was not finished, and the day stays open. Neither does a finish the server has
 * refused and parked.
 */
export function resolveCompletionToday(
  snapshot: WorkoutSnapshotPayload | null,
  pendingOps: PendingOp[],
): TodayCompletion | null {
  const plan = snapshot?.todayPlan ?? null;
  if (plan === null) return null;

  let newest: PendingOp | null = null;
  for (const op of pendingOps) {
    if (op.kind !== "finish_session") continue;
    // A finish the server refused is parked for a person to deal with, and
    // "saved on this phone, syncing" would be untrue of it: the day is no more
    // done than the server's own word says.
    if (op.status === "failed") continue;
    if (dayOfSession(op.entityId, snapshot, pendingOps) !== plan.workoutDayId) continue;
    if (newest === null || op.seq > newest.seq) newest = op;
  }

  if (newest !== null) {
    const payload = newest.payload as OperationOf<"finish_session">["payload"];
    return { sessionId: newest.entityId, endedAt: payload.completedAt, queued: true };
  }

  return plan.completedToday ? { ...plan.completedToday, queued: false } : null;
}

/** The plan day a session belongs to, from a queued start or the server's active session. */
function dayOfSession(
  sessionId: string,
  snapshot: WorkoutSnapshotPayload | null,
  pendingOps: PendingOp[],
): string | null {
  const start = pendingOps.find(
    (op) => op.kind === "start_session" && op.entityId === sessionId,
  );
  if (start !== undefined) {
    const payload = start.payload as OperationOf<"start_session">["payload"];
    return payload.workoutDayId ?? null;
  }

  const active = snapshot?.activeSession ?? null;
  return active !== null && active.id === sessionId ? active.workoutDayId : null;
}

/** Newest queued measured check-in wins; otherwise use the cached server value. */
export function resolveKnownBodyweightKg(
  snapshot: WorkoutSnapshotPayload | null,
  pendingOps: PendingOp[],
): number | null {
  let latest: PendingOp | null = null;
  for (const op of pendingOps) {
    if (op.kind !== "checkin") continue;
    const payload = op.payload as OperationOf<"checkin">["payload"];
    if (payload.bodyweightKg === undefined) continue;
    if (latest === null || op.seq > latest.seq) latest = op;
  }

  if (latest !== null) {
    return (latest.payload as OperationOf<"checkin">["payload"]).bodyweightKg ?? null;
  }

  const cached = snapshot?.preferences.bodyweightKg ?? null;
  return cached === null ? null : Number(cached);
}

/**
 * Whether a bodyweight was recorded for `date`, on the phone or on the server.
 *
 * A queued check-in for the day that carries a weight counts, and so does the
 * snapshot's latest measurement when it was taken that day. Anything older is
 * a stale answer the logger asks to refresh rather than reuse.
 */
export function hasBodyweightForDate(
  snapshot: WorkoutSnapshotPayload | null,
  pendingOps: PendingOp[],
  date: string,
): boolean {
  for (const op of pendingOps) {
    if (op.kind !== "checkin") continue;
    const payload = op.payload as OperationOf<"checkin">["payload"];
    if (payload.date === date && payload.bodyweightKg !== undefined) return true;
  }

  return snapshot?.preferences.bodyweightRecordedOn === date;
}

/**
 * Which session is under way, before any set operation is applied.
 *
 * The snapshot wins when the server knows of a session, because its copy
 * carries everything a projection can only guess at — anything applied by an
 * operation that has since drained and left the queue.
 *
 * It does not win unconditionally, though, and the earlier version of this
 * function returned it before ever reading the queue. A workout finished or
 * abandoned with no network has both a server that still calls it active and a
 * queued end operation saying otherwise, and the queue is the newer of the two.
 * Reading the queue means reading all of it.
 */
function resolveBaseSession(
  snapshot: WorkoutSnapshotPayload | null,
  pendingOps: PendingOp[],
): ActiveSession | null {
  const fromServer = snapshot?.activeSession ?? null;
  if (fromServer !== null && !isEndedInQueue(fromServer.id, pendingOps)) {
    return fromServer;
  }

  /**
   * Either the server knows of no session, or the one it knows of was ended on
   * this device — and a workout can be ended and another begun before either
   * operation is sent, so the queue is still worth asking.
   */
  const started = latestStartSession(pendingOps);
  if (started === null) return null;
  if (isEndedInQueue(started.entityId, pendingOps)) return null;

  return sessionSnapshotFrom({
    sessionId: started.entityId,
    payload: started.payload as OperationOf<"start_session">["payload"],
  });
}

/**
 * The operations that change a session's own rows, in `seq` order.
 *
 * Set operations and exercise-log operations are folded in ONE pass over one
 * sorted list rather than in two passes, so `seq` ordering stays global. Two
 * passes would order each kind correctly and the kinds relative to each other
 * arbitrarily — which is fine today, and stops being fine the first time two
 * kinds touch the same field.
 *
 * **`finish_session` and `abandon_session` are deliberately absent, and an
 * applier for either would be unreachable code.** The end state is owned one
 * level up: `resolveBaseSession` reads end operations straight out of the queue
 * and resolves to `null` before this function is ever called, both for the
 * server's copy of the session and for one begun on this device. Registering
 * them here would not merely be dead — it would imply the projection owns the
 * end state, which is the reading that leads someone to move the check and
 * reintroduce the bug `resolveBaseSession`'s own comment describes.
 */
export const PROJECTED_OPERATION_KINDS = new Set<PendingOp["kind"]>([
  "complete_set",
  "edit_set",
  "add_set",
  "remove_set",
  "flag_pain",
  "substitute_exercise",
]);

/**
 * The session as it will be once the queue drains.
 *
 * Every applier is idempotent and silently skips an operation whose target is
 * not in the tree, which is load-bearing rather than defensive. An operation
 * whose response was lost is both applied server-side and still queued (§6's
 * reclaim), so after a snapshot refresh the base already contains its effect
 * and this re-applies it. Every payload carries absolute values and never
 * increments, so re-application changes nothing — provided the appliers stay
 * written as "set to", never "add to".
 *
 * Operations are matched by the ids they target rather than filtered by queue
 * group first. Set-log and exercise-log ids are minted per session, so an
 * operation belonging to another workout matches nothing here and falls through
 * the same skip that covers a genuinely absent target.
 *
 * `status` is deliberately not consulted. A `failed` operation is still queued,
 * still retryable under the same `opId`, and still describes something the user
 * did — so it keeps its effect on screen beside a "Sync failed" indicator, and
 * discarding it is what takes that effect away. §11 makes discard the deliberate
 * act, and this is what makes it feel like one. Skipping failed operations here
 * would instead have a completed set flip back to empty on its own while its
 * operation sat in the failed list, which is the harder thing to explain to
 * someone holding a phone.
 *
 * One window this cannot close: the engine refreshes the snapshot only after a
 * whole drain finishes with no halted group, and operations leave the queue one
 * at a time as each is accepted. If one is accepted and the network dies before
 * the next, it is gone from the queue while the snapshot still predates it, and
 * that set reads uncompleted until a clean drain. That is display staleness and
 * not lost work — the server holds it, and completing it again is an update to
 * the same absolute values.
 */
export function projectPendingOps(
  session: ActiveSession,
  pendingOps: PendingOp[],
): ActiveSession {
  const ordered = pendingOps
    .filter((op) => PROJECTED_OPERATION_KINDS.has(op.kind))
    .sort((a, b) => a.seq - b.seq);

  if (ordered.length === 0) return session;

  // Copied before anything is written, so the snapshot object React is holding
  // is never mutated underneath it.
  const exerciseLogs = session.exerciseLogs.map((log) => ({
    ...log,
    setLogs: log.setLogs.map((set) => ({ ...set })),
  }));

  for (const op of ordered) {
    switch (op.kind) {
      case "complete_set":
        applyCompleteSet(exerciseLogs, op);
        break;
      case "edit_set":
        applyEditSet(exerciseLogs, op);
        break;
      case "add_set":
        applyAddSet(exerciseLogs, op);
        break;
      case "remove_set":
        applyRemoveSet(exerciseLogs, op);
        break;
      case "flag_pain":
        applyFlagPain(exerciseLogs, op);
        break;
      case "substitute_exercise":
        applySubstitute(exerciseLogs, op);
        break;
      default:
        break;
    }
  }

  return { ...session, exerciseLogs };
}

function applyCompleteSet(exerciseLogs: ExerciseLog[], op: PendingOp): void {
  const set = findSet(exerciseLogs, op.entityId);
  if (set === null) return;

  const payload = op.payload as OperationOf<"complete_set">["payload"];

  Object.assign(set, measurementPatch(payload), {
    completed: true,
    completedAt: payload.completedAt,
  });

  if (payload.isWarmup !== undefined) set.isWarmup = payload.isWarmup;
  if (payload.side !== undefined) set.side = payload.side;
}

/**
 * An edit changes measurements and, with `completed: false`, takes a tick back.
 *
 * An untick clears the completion time with the flag, as the server does, so a
 * set never keeps a time it was not done at. Nothing else an edit says can make
 * a set done: that is `complete_set`.
 */
function applyEditSet(exerciseLogs: ExerciseLog[], op: PendingOp): void {
  const set = findSet(exerciseLogs, op.entityId);
  if (set === null) return;

  const payload = op.payload as OperationOf<"edit_set">["payload"];

  Object.assign(set, measurementPatch(payload));

  if (payload.isWarmup !== undefined) set.isWarmup = payload.isWarmup;
  if (payload.side !== undefined) set.side = payload.side;
  if (payload.completed === false) {
    set.completed = false;
    set.completedAt = null;
  }
  if (payload.completedAt !== undefined) set.completedAt = payload.completedAt;
}

function applyAddSet(exerciseLogs: ExerciseLog[], op: PendingOp): void {
  const payload = op.payload as OperationOf<"add_set">["payload"];
  const log = exerciseLogs.find((candidate) => candidate.id === payload.exerciseLogId);
  if (log === undefined) return;

  const side = payload.side ?? "both";
  const existing = findSet(exerciseLogs, op.entityId);
  if (existing === null) {
    log.setLogs.push(projectedSet(op.entityId, payload, side));
  } else if (placeholders.has(existing)) {
    // The other half of a pair arrives after the half that stood in for it.
    Object.assign(existing, projectedSet(op.entityId, payload, side));
    placeholders.delete(existing);
  }

  if (
    payload.siblingSetLogId !== undefined &&
    (payload.side === "left" || payload.side === "right") &&
    findSet(exerciseLogs, payload.siblingSetLogId) === null
  ) {
    // Only the row's place: the sibling's own operation carries its values,
    // and this one's belong to the side it names.
    const placeholder = projectedSet(
      payload.siblingSetLogId,
      {
        exerciseLogId: payload.exerciseLogId,
        setNumber: payload.setNumber,
        ...(payload.isWarmup === undefined ? {} : { isWarmup: payload.isWarmup }),
      },
      payload.side === "left" ? "right" : "left",
    );
    placeholders.add(placeholder);
    log.setLogs.push(placeholder);
  }

  // Stable, so unilateral rows sharing a set number keep the order they were
  // added in rather than swapping between renders.
  log.setLogs.sort((a, b) => a.setNumber - b.setNumber);
}

/**
 * Rows standing in for the unqueued half of an added pair, until that half's own
 * operation fills them in. Keyed by the row object, which a projection makes
 * afresh each time, so nothing outlives the render it was made for.
 */
const placeholders = new WeakSet<SetLog>();

function projectedSet(
  id: string,
  payload: Pick<
    OperationOf<"add_set">["payload"],
    | keyof SetMeasurements
    | "exerciseLogId"
    | "setNumber"
    | "isWarmup"
    | "completed"
    | "completedAt"
  >,
  side: SetLog["side"],
): SetLog {
  return {
    ...emptySetLog(id, payload.exerciseLogId, payload.setNumber),
    ...measurementPatch(payload),
    isWarmup: payload.isWarmup ?? false,
    side,
    completed: payload.completed ?? false,
    completedAt: payload.completedAt ?? null,
  };
}

function applyRemoveSet(exerciseLogs: ExerciseLog[], op: PendingOp): void {
  const payload = op.payload as OperationOf<"remove_set">["payload"];
  const ids = new Set([op.entityId, payload.siblingSetLogId].filter(Boolean));
  for (const log of exerciseLogs) {
    log.setLogs = log.setLogs.filter((set) => !ids.has(set.id));
  }
}

/**
 * Pain on one exercise, projected so the flag is visible and not merely queued.
 *
 * PRODUCT_SPEC §17 makes this a data point that blocks progression, so a user
 * who taps it and sees nothing change has no way to tell whether the thing that
 * matters was recorded.
 *
 * `notes` is written only when the payload names it, which is the SERVER's
 * behaviour and not a precaution: `flagPain` spreads
 * `...(payload.note === undefined ? {} : { notes: payload.note })`, so an absent
 * note leaves the column alone. Writing `payload.note ?? null` here would clear
 * a note the server keeps, and the two would disagree about the same row until a
 * drain replaced this projection with the server's copy.
 */
function applyFlagPain(exerciseLogs: ExerciseLog[], op: PendingOp): void {
  const log = exerciseLogs.find((candidate) => candidate.id === op.entityId);
  if (log === undefined) return;

  const payload = op.payload as OperationOf<"flag_pain">["payload"];

  log.painFlag = payload.painFlag;
  if (payload.note !== undefined) log.notes = payload.note;
}

/**
 * A different exercise on the same logged row, mirroring the server exactly.
 *
 * Four fields change and nothing else, because that is what `substituteExercise`
 * does (`sessions.ts`): `plannedExerciseId` is never touched, so the substituted
 * exercise keeps the targets, the rest length and the group of the row it
 * replaced. The log object is mutated in place rather than re-minted for the same
 * reason — `id`, `position` and `setLogs` all have to survive, and re-minting is
 * how a superset comes to ungroup itself mid-set.
 *
 * What losing the plan link costs, concretely: rest falls back to the profile
 * default, `targetAssistedLoadKg` goes so an assisted row renders as bodyweight,
 * and `blocksFor` cannot resolve the group. Worse than any of those, a log whose
 * `plannedExerciseId` was dropped falls through `plannedExerciseFor`'s
 * `exerciseId` fallback — so substituting to an exercise another plan row happens
 * to name would silently bind that other row.
 *
 * `substitutionReason` is written only when the payload names it, and this is the
 * one place the obvious code is wrong. The applier passes
 * `substitutionReason: payload.reason` straight to Drizzle, which omits an
 * `undefined` value from the SET clause — so server-side an absent reason leaves
 * the existing reason in place. Writing `payload.reason ?? null` here would clear
 * it, and nothing would notice until a drain.
 */
function applySubstitute(exerciseLogs: ExerciseLog[], op: PendingOp): void {
  const log = exerciseLogs.find((candidate) => candidate.id === op.entityId);
  if (log === undefined) return;

  const payload = op.payload as OperationOf<"substitute_exercise">["payload"];

  log.exerciseId = payload.exerciseId;
  log.substituted = true;
  if (payload.reason !== undefined) log.substitutionReason = payload.reason;
  // The operation's own stamp, the one the server stores (pulled back only
  // when the phone ran ahead of it), so the moment does not move on a drain.
  // A swap queued by a build that sent none is read as before every tick.
  log.substitutedAt = payload.substitutedAt ?? null;
}

function findSet(exerciseLogs: ExerciseLog[], setLogId: string): SetLog | null {
  for (const log of exerciseLogs) {
    const set = log.setLogs.find((candidate) => candidate.id === setLogId);
    if (set) return set;
  }

  return null;
}

/**
 * The measurements an operation names, in the form the snapshot holds them.
 *
 * Postgres `numeric` arrives as text and the repositories pass it through
 * unparsed, so a projected value has to be rendered at the same scale the
 * column stores — otherwise a set visibly changes the moment its operation
 * drains and the server's own text replaces this one.
 *
 * Only fields the payload actually names are returned. An operation is a
 * partial update, and an absent field means "leave this alone", not "clear it".
 */
function measurementPatch(payload: SetMeasurementCorrection): Partial<SetLog> {
  const patch: Partial<SetLog> = {};
  // A null clears the stored value, as the server does; absence keeps it.
  const fixed = (value: number | null, digits: number): string | null =>
    value === null ? null : value.toFixed(digits);

  if (payload.loadKg !== undefined) patch.loadKg = fixed(payload.loadKg, 2);
  if (payload.addedLoadKg !== undefined) {
    patch.addedLoadKg = fixed(payload.addedLoadKg, 2);
  }
  if (payload.assistedLoadKg !== undefined) {
    patch.assistedLoadKg = fixed(payload.assistedLoadKg, 2);
  }
  if (payload.bodyweightKg !== undefined) {
    patch.bodyweightKg = fixed(payload.bodyweightKg, 2);
  }
  if (payload.distanceM !== undefined) patch.distanceM = fixed(payload.distanceM, 2);
  if (payload.speedKmh !== undefined) patch.speedKmh = fixed(payload.speedKmh, 2);
  if (payload.inclinePct !== undefined) {
    patch.inclinePct = fixed(payload.inclinePct, 1);
  }
  if (payload.rpe !== undefined) patch.rpe = payload.rpe.toFixed(1);
  if (payload.reps !== undefined) patch.reps = payload.reps;
  if (payload.durationSeconds !== undefined) {
    patch.durationSeconds = payload.durationSeconds;
  }
  if (payload.rir !== undefined) patch.rir = payload.rir;
  if (payload.effortScale !== undefined) patch.effortScale = payload.effortScale;
  if (payload.entryUnit !== undefined) patch.entryUnit = payload.entryUnit;
  // A cleared load takes its unit with it, as the server does.
  else if (clearsLoad(payload)) patch.entryUnit = null;

  return patch;
}

/** A row with nothing recorded, which `add_set`'s payload then fills in. */
function emptySetLog(id: string, exerciseLogId: string, setNumber: number): SetLog {
  return {
    id,
    exerciseLogId,
    setNumber,
    isWarmup: false,
    completed: false,
    side: "both",
    loadKg: null,
    addedLoadKg: null,
    assistedLoadKg: null,
    bodyweightKg: null,
    reps: null,
    durationSeconds: null,
    distanceM: null,
    speedKmh: null,
    inclinePct: null,
    rir: null,
    rpe: null,
    effortScale: null,
    entryUnit: null,
    completedAt: null,
  };
}

/**
 * The newest queued start, by `seq`.
 *
 * More than one can be queued — a workout started, abandoned and started again
 * with no network in between — and `seq` is Dexie's own insertion order, which
 * is the order the drain will send them in.
 */
function latestStartSession(pendingOps: PendingOp[]): PendingOp | null {
  let latest: PendingOp | null = null;

  for (const op of pendingOps) {
    if (op.kind !== "start_session") continue;
    if (latest === null || op.seq > latest.seq) latest = op;
  }

  return latest;
}

/** Whether a queued operation ends this session, whatever the server thinks. */
function isEndedInQueue(sessionId: string, pendingOps: PendingOp[]): boolean {
  return pendingOps.some((op) => endsASession(op) && op.entityId === sessionId);
}

function endsASession(op: PendingOp): boolean {
  return op.kind === "finish_session" || op.kind === "abandon_session";
}

/**
 * The workouts this device has ended but not yet delivered.
 *
 * History is a server read (PRODUCT_SPEC §14 puts the offline scope at the
 * active workout, not a replica of the database), so a workout finished in
 * airplane mode is on this phone and nowhere else — and a history screen that
 * simply omitted it would be telling the user their workout was lost. §8 forbids
 * claiming server persistence for local-only data; not denying local data is the
 * same obligation from the other side. This is what the history screen counts to
 * say so.
 *
 * Deduplicated, because finishing and abandoning the same session can both be
 * queued — a finish that parked as failed, then an abandon to get out of it —
 * and that is one workout the server has not heard about, not two.
 *
 * It lives beside `isEndedInQueue` rather than in the history feature so that
 * "which operations end a workout" is answered in one place. Two answers would
 * drift the first time an eleventh operation kind could close a session.
 */
export function unsyncedEndedSessionIds(pendingOps: readonly PendingOp[]): string[] {
  const ids = new Set<string>();

  for (const op of pendingOps) {
    if (endsASession(op)) ids.add(op.entityId);
  }

  return [...ids];
}
