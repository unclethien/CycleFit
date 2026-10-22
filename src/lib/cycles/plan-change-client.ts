import { z } from "zod";
import { activeAccount, assertAccountCurrent } from "@/lib/auth/active-account";
import {
  DRAFT_POLL_PACE,
  mayHaveLandedAnyway,
  sleep,
  type PollPace,
} from "@/lib/cycles/await-written-cycle";
import type { PlanChangeApproval, PlanChangeRequest } from "@/lib/cycles/plan-controls";
import type { SyncEngineState } from "@/lib/offline/sync-engine";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { fetchJson } from "@/lib/query/fetch-json";
import {
  rewriteDateSchema,
  rewriteDraftSchema,
  type RewriteDraft,
} from "@/lib/cycles/rewrite-proposal";

/**
 * The client half of a plan change (docs/OFFLINE_SYNC.md, plan controls).
 *
 * Four requests, each idempotent by the request id the client mints: preview,
 * record the intent, for a reset plan the replacement, then approve. Responses
 * are parsed rather than cast — the server that answers may be newer than the
 * client asking, and a preview the client misreads is a change the user never
 * saw. Browser-safe: no server imports.
 */

const localDate = z.iso.date();
const contextHash = z.string().regex(/^[a-f0-9]{64}$/);

const previewBase = {
  cycleId: z.uuid(),
  expectedRevision: z.int().min(0),
  contextHash,
  today: localDate,
  previewOnly: z.literal(true),
};

export const restDayPreviewSchema = z.object({
  ...previewBase,
  kind: z.literal("skip"),
  restDayId: z.uuid(),
  moves: z.array(
    z.object({
      workoutDayId: z.uuid(),
      name: z.string().nullable(),
      isRest: z.boolean(),
      fromDate: localDate,
      toDate: localDate,
    }),
  ),
  unavailableDates: z.array(localDate),
  consecutiveWorkouts: z.array(
    z.object({ startsOn: localDate, endsOn: localDate, days: z.int() }),
  ),
  requiresAvailabilityConfirmation: z.boolean(),
});
export type RestDayPreview = z.infer<typeof restDayPreviewSchema>;

/**
 * One day's move in a swap or a reschedule.
 *
 * `landsInPast` is carried per move rather than derived here from `today`: the
 * server decided it in the owner's own zone, and a screen that recomputed it
 * from the device clock could show a different answer than the one approved.
 */
const dayMoveSchema = z.object({
  workoutDayId: z.uuid(),
  name: z.string().nullable(),
  isRest: z.boolean(),
  fromOffset: z.int().min(0),
  toOffset: z.int().min(0),
  fromDate: localDate,
  toDate: localDate,
  landsInPast: z.boolean(),
});

/** Exchanging two exact dates. */
export const swapPreviewSchema = z.object({
  ...previewBase,
  kind: z.literal("swap"),
  dates: z.tuple([localDate, localDate]),
  moves: z.array(dayMoveSchema),
  unavailableDates: z.array(localDate),
  requiresAvailabilityConfirmation: z.boolean(),
});
export type SwapPreview = z.infer<typeof swapPreviewSchema>;

/**
 * A skipped day brought to today: the date, the arrangement the server worked
 * out for it (recorded beside the date, never composed on the device), and the
 * workout that will not happen this cycle when no rest day was left ahead.
 */
export const catchUpDetailsSchema = z.object({
  missedDate: localDate,
  assignments: z.array(z.object({ date: localDate, from: localDate })).min(2),
  dropped: z.object({ workoutDayId: z.uuid(), name: z.string().nullable() }).nullable(),
});
export type CatchUpDetails = z.infer<typeof catchUpDetailsSchema>;

/**
 * Putting the remaining days into a new arrangement: only the days that change
 * date. A catch-up is the same preview with the details above; a build that
 * does not know them reads it as the arrangement it is.
 */
export const reschedulePreviewSchema = z.object({
  ...previewBase,
  kind: z.literal("reschedule"),
  moves: z.array(dayMoveSchema),
  unavailableDates: z.array(localDate),
  requiresAvailabilityConfirmation: z.boolean(),
  catchUp: catchUpDetailsSchema.optional(),
});
export type ReschedulePreview = z.infer<typeof reschedulePreviewSchema>;
/** A reschedule preview that is a catch-up. */
export type CatchUpPreview = ReschedulePreview & { catchUp: CatchUpDetails };

export const resetPreviewSchema = z.object({
  ...previewBase,
  kind: z.literal("reset"),
  currentStartsOn: localDate,
  currentEndsOn: localDate,
  startsOn: localDate,
  /** The training day the replacement should open on, when one was asked for. */
  startWith: z.string().optional(),
  loggedWorkouts: z.int().min(0),
  keepsCurrentPlan: z.literal(true),
  requiresReplacementApproval: z.literal(true),
});
export type ResetPreview = z.infer<typeof resetPreviewSchema>;

/**
 * Replacing the days still ahead, with today when nothing has opened it.
 *
 * Carries the dates it would cover and the session length the days are held
 * to, so the screen can say what it is about to do before the plan is touched.
 */
export const rewritePreviewSchema = z.object({
  ...previewBase,
  kind: z.literal("rewrite"),
  dates: z.array(rewriteDateSchema),
  includesToday: z.boolean(),
  budgetMinutes: z.int().nullable(),
  /** The session the first replaced training day should carry, when one was asked for. */
  startWith: z.string().optional(),
});
export type RewritePreview = z.infer<typeof rewritePreviewSchema>;

/**
 * Ending the plan: what stays, said from the sessions the server counted, so the
 * line a card writes never depends on anything a model said.
 */
export const endPreviewSchema = z.object({
  ...previewBase,
  kind: z.literal("end"),
  loggedWorkouts: z.int().min(0),
});
export type EndPreview = z.infer<typeof endPreviewSchema>;

/**
 * Adding whole weeks to the end of the plan.
 *
 * Carries every day it adds, with its date, so the card says what the plan
 * gains before anything is written, and the day the plan then ends on. The
 * weeks and the dates are the server's: a screen that counted them itself could
 * disagree with the plan the approval writes.
 */
export const extendPreviewSchema = z.object({
  ...previewBase,
  kind: z.literal("extend"),
  weeks: z.int().min(1),
  currentEndsOn: localDate,
  endsOn: localDate,
  dayCount: z.int().min(1),
  days: z.array(
    z.object({
      dayOffset: z.int().min(0),
      date: localDate,
      name: z.string().nullable(),
      isRest: z.boolean(),
    }),
  ),
});
export type ExtendPreview = z.infer<typeof extendPreviewSchema>;

/**
 * One planned exercise's whole target, before and after. A bundle is applied
 * as one, so the diff is read as one: the app never pairs a load it computed
 * with a rep count from somewhere else.
 */
const targetBundleSchema = z.object({
  exerciseId: z.uuid(),
  sets: z.number().nullable(),
  repMin: z.number().nullable(),
  repMax: z.number().nullable(),
  targetLoad: z.number().nullable(),
  targetDurationSeconds: z.number().nullable(),
});

/** The edit modes this build can describe; the server may send others. */
export const KNOWN_PLAN_EDIT_MODES = [
  "permission",
  "user_explicit",
  "substitute",
  "coach_targets",
  "add_exercise",
  "remove_exercise",
] as const;
export type KnownPlanEditMode = (typeof KNOWN_PLAN_EDIT_MODES)[number];

export function isKnownPlanEditMode(mode: string): mode is KnownPlanEditMode {
  return (KNOWN_PLAN_EDIT_MODES as readonly string[]).includes(mode);
}

/** The modes the coach alone writes: direct edits the app checked against its limits. */
const COACH_PLAN_EDIT_MODES: readonly string[] = [
  "coach_targets",
  "add_exercise",
  "remove_exercise",
];

/** True when any change is one of the coach's direct edits. */
export function hasCoachPlanEdit(preview: {
  changes: readonly { mode: string }[];
}): boolean {
  return preview.changes.some((change) => COACH_PLAN_EDIT_MODES.includes(change.mode));
}

/** True when any change names a mode this build cannot label or vouch for. */
export function hasUnknownPlanEditMode(preview: {
  changes: readonly { mode: string }[];
}): boolean {
  return preview.changes.some((change) => !isKnownPlanEditMode(change.mode));
}

export const planEditChangeSchema = z.object({
  plannedExerciseId: z.uuid(),
  dayOffset: z.int().nonnegative(),
  /** The day's calendar date; absent from a preview a server wrote before it said. */
  date: z.iso.date().optional(),
  exerciseName: z.string(),
  /**
   * Where the values came from. `permission` is a bundle the app computed from
   * the log, `user_explicit` is what the owner typed and confirmed, and
   * `substitute` swaps the exercise in the slot. The screen must say which:
   * they carry different authority and the user is the one deciding.
   *
   * Any string parses: a newer server names modes this build has never heard
   * of, and rejecting the preview would fail the whole reply. `isKnownPlanEditMode`
   * says which ones this build can label.
   */
  mode: z.string(),
  before: targetBundleSchema,
  after: targetBundleSchema,
  /** The progression engine's own account of a computed bundle. */
  why: z.array(z.union([z.string(), z.number()])).nullable(),
});
export type PlanEditChange = z.infer<typeof planEditChangeSchema>;

/**
 * An edit preview. Unlike the other two it carries no `today` or `previewOnly`:
 * an edit is a set of writes to named planned exercises, not a rotation of the
 * calendar around the current date.
 */
export const editPreviewSchema = z.object({
  kind: z.literal("edit"),
  cycleId: z.uuid(),
  expectedRevision: z.int().min(0),
  contextHash,
  unit: z.enum(["kg", "lb"]),
  changes: z.array(planEditChangeSchema),
  warnings: z.array(z.string()),
});
export type EditPreview = z.infer<typeof editPreviewSchema>;

const previewResponseSchema = z.object({
  preview: z.discriminatedUnion("kind", [
    restDayPreviewSchema,
    resetPreviewSchema,
    swapPreviewSchema,
    reschedulePreviewSchema,
    rewritePreviewSchema,
    endPreviewSchema,
    extendPreviewSchema,
  ]),
});

const recordResponseSchema = z.object({
  replayed: z.boolean(),
  request: z.object({
    requestId: z.uuid(),
    kind: z.enum([
      "reset",
      "skip",
      "edit",
      "swap",
      "reschedule",
      "rewrite",
      "end",
      "extend",
    ]),
    status: z.string(),
  }),
});

export const restDayResultSchema = z.object({
  kind: z.literal("skip"),
  cycleId: z.uuid(),
  appliedAt: z.iso.datetime({ offset: true }),
  revision: z.int().min(0),
  today: localDate,
  moves: z.array(
    z.object({ workoutDayId: z.uuid(), fromDate: localDate, toDate: localDate }),
  ),
  unavailableDates: z.array(localDate),
});
export const swapResultSchema = z.object({
  kind: z.literal("swap"),
  cycleId: z.uuid(),
  appliedAt: z.iso.datetime({ offset: true }),
  revision: z.int().min(0),
  today: localDate,
  dates: z.tuple([localDate, localDate]),
  moves: z.array(
    z.object({
      workoutDayId: z.uuid(),
      fromDate: localDate,
      toDate: localDate,
      landsInPast: z.boolean(),
    }),
  ),
  unavailableDates: z.array(localDate),
});
export const rescheduleResultSchema = z.object({
  kind: z.literal("reschedule"),
  cycleId: z.uuid(),
  appliedAt: z.iso.datetime({ offset: true }),
  revision: z.int().min(0),
  today: localDate,
  moves: z.array(
    z.object({
      workoutDayId: z.uuid(),
      fromDate: localDate,
      toDate: localDate,
      landsInPast: z.boolean(),
    }),
  ),
  unavailableDates: z.array(localDate),
});
export const resetResultSchema = z.object({
  kind: z.literal("reset"),
  archivedCycleId: z.uuid(),
  replacementCycleId: z.uuid(),
  appliedAt: z.iso.datetime({ offset: true }),
});
export const rewriteResultSchema = z.object({
  kind: z.literal("rewrite"),
  cycleId: z.uuid(),
  appliedAt: z.iso.datetime({ offset: true }),
  revision: z.int().min(0),
  today: localDate,
  rewrittenOffsets: z.array(z.int().min(0)),
  source: z.enum(["trim", "model"]),
});
export const endResultSchema = z.object({
  kind: z.literal("end"),
  cycleId: z.uuid(),
  appliedAt: z.iso.datetime({ offset: true }),
  loggedWorkouts: z.int().min(0),
});
export const extendResultSchema = z.object({
  kind: z.literal("extend"),
  cycleId: z.uuid(),
  appliedAt: z.iso.datetime({ offset: true }),
  revision: z.int().min(0),
  weeks: z.int().min(1),
  endsOn: localDate,
  dayCount: z.int().min(1),
});
export const editResultSchema = z.object({
  kind: z.literal("edit"),
  cycleId: z.uuid(),
  appliedAt: z.iso.datetime({ offset: true }),
  revision: z.int().min(0),
  changes: z.array(planEditChangeSchema),
  /** Evidence keys this apply spent, so the same increase cannot compound. */
  consumed: z.array(
    z.object({ exerciseId: z.uuid(), evidenceFingerprint: z.string() }),
  ),
});
const applyResponseSchema = z.object({
  replayed: z.boolean(),
  result: z.discriminatedUnion("kind", [
    restDayResultSchema,
    resetResultSchema,
    editResultSchema,
    swapResultSchema,
    rescheduleResultSchema,
    rewriteResultSchema,
    endResultSchema,
    extendResultSchema,
  ]),
});
export type PlanChangeResult = z.infer<typeof applyResponseSchema>["result"];

const replacementResponseSchema = z.object({
  replacement: z.object({
    ok: z.literal(true),
    cycleId: z.uuid(),
    existing: z.boolean(),
    source: z.enum(["deterministic", "ai"]).optional(),
    summary: z.string().optional(),
    warnings: z.array(z.string()).optional(),
    /** Set when the plan was asked to open on a named session and does not. */
    startWithUnmet: z
      .object({ requested: z.string(), actual: z.string().nullable() })
      .optional(),
  }),
});
export type ReplacementDraft = z.infer<typeof replacementResponseSchema>["replacement"];

const cancelResponseSchema = z.object({
  ok: z.literal(true),
  status: z.literal("cancelled"),
  discardedCycleId: z.uuid().nullable(),
});

const changes = (cycleId: string, path = "") => `/api/cycles/${cycleId}/changes${path}`;
const post = (url: string, body: unknown, signal?: AbortSignal) =>
  fetchJson<unknown>(url, {
    method: "POST",
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });

export async function previewRestDay(
  cycleId: string,
  input: { expectedRevision: number; requestedDate: string },
  signal?: AbortSignal,
): Promise<RestDayPreview> {
  const { preview } = previewResponseSchema.parse(
    await post(changes(cycleId, "/preview"), { kind: "skip", ...input }, signal),
  );
  if (preview.kind !== "skip")
    throw new Error("The server previewed a different change.");
  return preview;
}

/**
 * Previews exchanging two exact dates.
 *
 * The pair goes to the server in the order the user picked it and comes back in
 * calendar order, because which of the two is "first" is a fact about the
 * calendar rather than about the tap order.
 */
export async function previewSwapDays(
  cycleId: string,
  input: { expectedRevision: number; requestedDates: [string, string] },
  signal?: AbortSignal,
): Promise<SwapPreview> {
  const { preview } = previewResponseSchema.parse(
    await post(changes(cycleId, "/preview"), { kind: "swap", ...input }, signal),
  );
  if (preview.kind !== "swap")
    throw new Error("The server previewed a different change.");
  return preview;
}

/**
 * Previews bringing a skipped day to today. The server arranges it, so only the
 * date goes up; what comes back is the arrangement to review and then record.
 */
export async function previewCatchUp(
  cycleId: string,
  input: { expectedRevision: number; catchUpFrom: string },
  signal?: AbortSignal,
): Promise<CatchUpPreview> {
  const { preview } = previewResponseSchema.parse(
    await post(changes(cycleId, "/preview"), { kind: "reschedule", ...input }, signal),
  );
  if (preview.kind !== "reschedule" || preview.catchUp === undefined)
    throw new Error("The server previewed a different change.");
  return { ...preview, catchUp: preview.catchUp };
}

export async function previewReset(
  cycleId: string,
  input: { expectedRevision: number },
  signal?: AbortSignal,
): Promise<ResetPreview> {
  const { preview } = previewResponseSchema.parse(
    await post(changes(cycleId, "/preview"), { kind: "reset", ...input }, signal),
  );
  if (preview.kind !== "reset")
    throw new Error("The server previewed a different change.");
  return preview;
}

/** Previews replacing the rest of the plan; today is the first day it may cover. */
export async function previewRewrite(
  cycleId: string,
  input: { expectedRevision: number; requestedDate: string },
  signal?: AbortSignal,
): Promise<RewritePreview> {
  const { preview } = previewResponseSchema.parse(
    await post(changes(cycleId, "/preview"), { kind: "rewrite", ...input }, signal),
  );
  if (preview.kind !== "rewrite")
    throw new Error("The server previewed a different change.");
  return preview;
}

export async function recordPlanChange(
  request: PlanChangeRequest,
  signal?: AbortSignal,
): Promise<z.infer<typeof recordResponseSchema>> {
  return recordResponseSchema.parse(
    await post(changes(request.cycleId), request, signal),
  );
}

export async function approvePlanChange(
  cycleId: string,
  approval: PlanChangeApproval,
  signal?: AbortSignal,
): Promise<z.infer<typeof applyResponseSchema>> {
  return applyResponseSchema.parse(
    await post(changes(cycleId, "/apply"), approval, signal),
  );
}

const rewriteResponseSchema = z.object({ rewrite: rewriteDraftSchema });
const waitingRewriteSchema = z.object({ rewrite: rewriteDraftSchema.nullable() });
const waitingReplacementSchema = z.object({
  replacement: replacementResponseSchema.shape.replacement.nullable(),
});

export { DRAFT_POLL_PACE };

/**
 * Reads for the draft until one that answers the request is bound or the
 * attempts run out. A read that fails counts as an attempt: it is the
 * connection that just dropped the request, and the next one may get through.
 * An answer the server gave on purpose — the request was closed, say — ends the
 * wait.
 */
async function awaitBoundDraft<T>(
  read: (signal?: AbortSignal) => Promise<T | null>,
  answers: (draft: T) => boolean,
  pace: PollPace,
  signal?: AbortSignal,
): Promise<T | null> {
  const account = activeAccount();
  for (let attempt = 0; attempt < pace.attempts; attempt += 1) {
    if (attempt > 0) await sleep(pace.intervalMs, signal);
    if (signal?.aborted) return null;
    assertAccountCurrent(account);
    try {
      const draft = await read(signal);
      if (draft !== null && answers(draft)) return draft;
    } catch (error) {
      if (isStaleAccountError(error)) throw error;
      if (!mayHaveLandedAnyway(error)) return null;
    }
  }
  return null;
}

/**
 * Plans a draft with one long request.
 *
 * Planning with the model is one long request, and a tunnel answers 524 before
 * the server has finished. The server keeps going and binds the draft, so a
 * failure of that shape is read back for a while before it is reported, rather
 * than asking again and starting a second plan. `answers` says which bound
 * draft is the answer, or is null when none can be told apart: a regenerate
 * leaves the draft it replaces bound until the new one lands, so a read would
 * hand that one back as if it were the answer unless the caller names it.
 */
async function planOrAwaitBound<T>(
  send: () => Promise<T>,
  read: (signal?: AbortSignal) => Promise<T | null>,
  answers: ((draft: T) => boolean) | null,
  pace: PollPace,
  signal?: AbortSignal,
): Promise<T> {
  try {
    return await send();
  } catch (error) {
    if (answers === null || !mayHaveLandedAnyway(error)) throw error;
    const written = await awaitBoundDraft(read, answers, pace, signal);
    if (written === null) throw error;
    return written;
  }
}

const requestPath = (kind: "replacement" | "rewrite", requestId: string) =>
  `/${kind}?requestId=${encodeURIComponent(requestId)}`;

/** The replacement the server has bound to a recorded reset, or null while it is still planning one. */
export async function readReplacement(
  cycleId: string,
  requestId: string,
  signal?: AbortSignal,
): Promise<ReplacementDraft | null> {
  return waitingReplacementSchema.parse(
    await fetchJson<unknown>(
      changes(cycleId, requestPath("replacement", requestId)),
      signal ? { signal } : {},
    ),
  ).replacement;
}

/**
 * Writes the replacement cycle as a draft for the recorded reset; nothing goes
 * live. A regenerate that names the draft it is `replacing` (the one on screen)
 * survives a cut request too: it waits for a different draft to be bound.
 */
export async function planReplacement(
  cycleId: string,
  input: { requestId: string; regenerate: boolean; replacing?: string },
  signal?: AbortSignal,
  pace: PollPace = DRAFT_POLL_PACE,
): Promise<ReplacementDraft> {
  const { replacing, ...body } = input;
  return planOrAwaitBound(
    async () =>
      replacementResponseSchema.parse(
        await post(changes(cycleId, "/replacement"), body, signal),
      ).replacement,
    (readSignal) => readReplacement(cycleId, input.requestId, readSignal),
    !input.regenerate
      ? () => true
      : replacing === undefined
        ? null
        : (draft) => draft.cycleId !== replacing,
    pace,
    signal,
  );
}

/** The draft the server has bound to a recorded rewrite, or null while it is still planning one. */
export async function readRewrite(
  cycleId: string,
  requestId: string,
  signal?: AbortSignal,
): Promise<RewriteDraft | null> {
  return waitingRewriteSchema.parse(
    await fetchJson<unknown>(
      changes(cycleId, requestPath("rewrite", requestId)),
      signal ? { signal } : {},
    ),
  ).rewrite;
}

/**
 * Writes the replacement days as a draft for the recorded rewrite; nothing goes
 * live. A regenerate that names the draft it is `replacing` (the one on screen)
 * survives a cut request too: it waits for a different draft to be bound.
 */
export async function planRewrite(
  cycleId: string,
  input: { requestId: string; regenerate: boolean; replacing?: string },
  signal?: AbortSignal,
  pace: PollPace = DRAFT_POLL_PACE,
): Promise<RewriteDraft> {
  const { replacing, ...body } = input;
  return planOrAwaitBound(
    async () =>
      rewriteResponseSchema.parse(
        await post(changes(cycleId, "/rewrite"), body, signal),
      ).rewrite,
    (readSignal) => readRewrite(cycleId, input.requestId, readSignal),
    !input.regenerate
      ? () => true
      : replacing === undefined
        ? null
        : (draft) => draft.draftId !== replacing,
    pace,
    signal,
  );
}

export async function cancelPlanChange(
  cycleId: string,
  requestId: string,
  signal?: AbortSignal,
): Promise<z.infer<typeof cancelResponseSchema>> {
  return cancelResponseSchema.parse(
    await post(changes(cycleId, "/cancel"), { requestId }, signal),
  );
}

const endResponseSchema = z.object({
  cycleId: z.uuid(),
  status: z.literal("archived"),
});
const deleteResponseSchema = z.object({ cycleId: z.uuid() });

/** Archives the active plan; its workouts stay, and it gets no review. */
export async function endPlan(cycleId: string): Promise<void> {
  endResponseSchema.parse(await post(`/api/cycles/${cycleId}/end`, {}));
}

/** Deletes a plan nobody trained on; the server refuses one with any workout. */
export async function deletePlan(cycleId: string): Promise<void> {
  deleteResponseSchema.parse(
    await fetchJson<unknown>(`/api/cycles/${cycleId}`, { method: "DELETE" }),
  );
}

/**
 * Whether this device may offer a plan control right now.
 *
 * A control changes the plan other queued operations were written against, so
 * the queue must be empty first: a pending, in-flight or failed row is a start
 * or a set the server has not yet seen, and moving the plan under it is how a
 * workout lands on the wrong day. The engine's own state is the input rather
 * than a fresh Dexie read, and callers re-ask right before approving.
 */
export type PlanControlAvailability =
  "ready" | "syncing" | "offline" | "reauth" | "unknown";

export function planControlAvailability(
  state: SyncEngineState,
): PlanControlAvailability {
  if (!state.initialized) return "unknown";
  if (state.reauthRequired) return "reauth";
  if (!state.reachable) return "offline";
  if (state.pendingCount > 0) return "syncing";
  return "ready";
}

export const PLAN_CONTROL_UNAVAILABLE: Record<
  Exclude<PlanControlAvailability, "ready">,
  string
> = {
  unknown: "Checking for changes still on this phone…",
  syncing: "Wait until this phone's changes are saved before changing your plan.",
  offline: "Plan changes need a connection. Your workouts still log offline.",
  reauth: "Sign in again before changing your plan.",
};
