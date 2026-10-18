import type { ExerciseListParams } from "@/lib/exercises/list-params";
import type { WorkoutImportFilter } from "@/lib/imports/contract";

/**
 * Query-key factories (FRONTEND_DATA_ARCHITECTURE.md §2).
 *
 * Shape is always `all → lists → list(filters) → detail(id)` so invalidation
 * can target any level (§3). A key must include EVERY input that affects the
 * result — keying on a subset and re-filtering client-side reintroduces a
 * second, divergent notion of "what matches".
 *
 * Later phases add `sessionKeys` and `planDraftKeys` here in the same shape.
 */

export const authKeys = {
  all: ["auth"] as const,
  session: () => [...authKeys.all, "session"] as const,
  registrationMode: () => [...authKeys.all, "registration-mode"] as const,
};

export const passkeyKeys = {
  all: ["passkeys"] as const,
  lists: () => [...passkeyKeys.all, "list"] as const,
};

export const sessionKeys = {
  all: ["sessions"] as const,
  lists: () => [...sessionKeys.all, "list"] as const,
};

export const inviteKeys = {
  all: ["invites"] as const,
  lists: () => [...inviteKeys.all, "list"] as const,
};

/**
 * Exercise library (FRONTEND_DATA_ARCHITECTURE.md §5).
 *
 * `list` takes the WHOLE validated param object — filters, sort and page — not
 * a subset. §2 is explicit that keying on part of the state and re-filtering
 * the cached result client-side reintroduces a second notion of "what matches"
 * and defeats the server-side pagination this endpoint exists to provide.
 */
export const exerciseKeys = {
  all: ["exercises"] as const,
  lists: () => [...exerciseKeys.all, "list"] as const,
  list: (params: ExerciseListParams) => [...exerciseKeys.lists(), params] as const,
  details: () => [...exerciseKeys.all, "detail"] as const,
  detail: (slug: string) => [...exerciseKeys.details(), slug] as const,
  searches: () => [...exerciseKeys.all, "search"] as const,
  search: (query: string, limit: number) =>
    [...exerciseKeys.searches(), query, limit] as const,
};

/**
 * What the user thinks of an exercise: favourite, disliked, or neither.
 *
 * Keyed on the exercise rather than held as a slice of its detail: the detail
 * is a Server Component read and the verdict is a mutation the client owns, so
 * pressing "Not for me" invalidates this and the review — which reads the
 * dislike as a refresh signal — and leaves the catalog read alone.
 */
export const preferenceKeys = {
  all: ["exercise-preferences"] as const,
  details: () => [...preferenceKeys.all, "detail"] as const,
  detail: (exerciseId: string) => [...preferenceKeys.details(), exerciseId] as const,
};

/**
 * The offline snapshot (OFFLINE_SYNC.md §2).
 *
 * `cached` and `live` are separate keys for the same data on purpose: the
 * screen renders whichever it has, and the Dexie read must not be invalidated
 * when the network read fails. Collapsing them would make an offline cold start
 * wait on — and then inherit the error state of — a request that cannot succeed.
 */
export const workoutKeys = {
  all: ["workouts"] as const,
  snapshots: () => [...workoutKeys.all, "snapshot"] as const,
  cachedSnapshot: (queueOwnerId: string) =>
    [...workoutKeys.snapshots(), queueOwnerId, "cached"] as const,
  liveSnapshot: (queueOwnerId: string) =>
    [...workoutKeys.snapshots(), queueOwnerId, "live"] as const,
  /**
   * The queue rows themselves, read alongside the snapshot (§2).
   *
   * Deliberately carries nothing from the engine's published state. Keying it
   * on the pending COUNT looked equivalent and is not: a drain flips an
   * operation from `pending` to `failed` in place, leaving the count untouched,
   * so the key would not change and the screen would keep rendering rows from
   * before the failure. The engine's own notifications invalidate this instead.
   */
  pendingOps: (queueOwnerId: string) =>
    [...workoutKeys.all, queueOwnerId, "pending-ops"] as const,
};

/**
 * One day's check-in as the server stores it (OFFLINE_SYNC.md §2).
 *
 * Every key carries the owner as well as the date. The query client is already
 * one per account epoch, so the owner is not what keeps two people apart here;
 * it is what keeps a late answer honest. An answer can only ever land on the key
 * it was asked under, and a key naming the owner and the day means a read begun
 * for yesterday, or for the account before a switch, has nowhere to land that
 * the editor for today is reading.
 *
 * `queue` is the device's own queue read beside it, stamped so the projection
 * can tell whether a baseline was asked for before or after a queued check-in
 * left. Its own key rather than `workoutKeys.pendingOps`, because the stamp is
 * part of the answer and the other readers of that key neither need nor produce
 * one.
 */
export const checkinKeys = {
  all: ["checkins"] as const,
  owner: (ownerId: string) => [...checkinKeys.all, ownerId] as const,
  details: (ownerId: string) => [...checkinKeys.owner(ownerId), "detail"] as const,
  detail: (ownerId: string, date: string) =>
    [...checkinKeys.details(ownerId), date] as const,
  queue: (ownerId: string) => [...checkinKeys.owner(ownerId), "queue"] as const,
};

/**
 * Onboarding. `status` is deliberately its own key rather than a slice of
 * `state`: `/today` asks the cheap question on every cold start and must not
 * pull both catalogs into the cache to answer it.
 */
export const onboardingKeys = {
  all: ["onboarding"] as const,
  state: () => [...onboardingKeys.all, "state"] as const,
  status: () => [...onboardingKeys.all, "status"] as const,
};

/**
 * Settings. One key for the preferences read; a save primes it with the stored
 * body and invalidates the snapshot and onboarding keys, which is where the
 * logger and `/today` actually read these values from.
 */
export const settingsKeys = {
  all: ["settings"] as const,
  preferences: () => [...settingsKeys.all, "preferences"] as const,
  /**
   * Notification consent. Its own key rather than a slice of `preferences`:
   * the two are separate reads behind separate flags — the notifications
   * endpoint answers 404 when `ENABLE_PUSH` is off — and merging them would
   * make the whole settings screen fail on a deployment without push.
   */
  notifications: () => [...settingsKeys.all, "notifications"] as const,
};

/**
 * Training cycles. `detail` takes the cycle id; the builder edits one cycle at
 * a time and invalidates the list on every structural change, because a saved
 * day count or an activation both change how the list reads.
 */
export const cycleKeys = {
  all: ["cycles"] as const,
  lists: () => [...cycleKeys.all, "list"] as const,
  list: () => [...cycleKeys.lists()] as const,
  details: () => [...cycleKeys.all, "detail"] as const,
  detail: (cycleId: string) => [...cycleKeys.details(), cycleId] as const,
};

/**
 * Cycle reviews. Keyed on the CYCLE rather than on the review's own id: the
 * screen is opened from a cycle and asks "what does this cycle's review say",
 * an answer that includes "there is none yet" — a key carrying a review id
 * could not name that state, and computing one would then have nothing to
 * invalidate.
 */
export const reviewKeys = {
  all: ["reviews"] as const,
  details: () => [...reviewKeys.all, "detail"] as const,
  detail: (cycleId: string) => [...reviewKeys.details(), cycleId] as const,
};

/**
 * Coach conversations. `thread` holds the thread row and its messages together
 * because that is how the server answers and how the screen renders: splitting
 * them would only let a reply appear beside a header from before it.
 *
 * Every key carries the account it belongs to. A conversation is the most
 * private thing this app stores — it names injuries, it quotes the log, and the
 * server answers it from the session cookie. Two people sharing a browser would
 * otherwise meet each other's threads in the cache between the switch and the
 * first refetch, and a reply still in flight when the account changed would land
 * on the key the next person is reading. `owner` is the whole of one account's
 * coach cache, so a switch can cancel and remove exactly that and nothing else.
 */
export const coachKeys = {
  all: ["coach"] as const,
  owner: (userId: string) => [...coachKeys.all, userId] as const,
  lists: (userId: string) => [...coachKeys.owner(userId), "list"] as const,
  threads: (userId: string) => [...coachKeys.owner(userId), "thread"] as const,
  thread: (userId: string, threadId: string) =>
    [...coachKeys.threads(userId), threadId] as const,
};

/**
 * Stats. Each key carries its own window, because the window IS the question:
 * a body map over seven days and one over twenty-eight are different answers,
 * not the same answer at two zoom levels, and caching them under one key would
 * show the wrong one for a frame on every switch.
 */
export const statsKeys = {
  all: ["stats"] as const,
  heatmap: (weeks: number) => [...statsKeys.all, "heatmap", weeks] as const,
  muscles: (days: number) => [...statsKeys.all, "muscles", days] as const,
  exercises: () => [...statsKeys.all, "exercises"] as const,
  series: (exerciseId: string) => [...statsKeys.all, "series", exerciseId] as const,
  /**
   * The records this user holds. Keyed on the limit for the same reason the
   * others carry their window: a list of ten and a list of fifty are different
   * answers, and a tile counting the cached ten would under-report.
   */
  records: (limit: number) => [...statsKeys.all, "records", limit] as const,
  volume: (weeks: number) => [...statsKeys.all, "volume", weeks] as const,
  /**
   * The weigh-ins. No argument, because the route takes none: a weight history
   * is short enough to read whole, so there is no window to key on.
   */
  bodyweight: () => [...statsKeys.all, "bodyweight"] as const,
};

/**
 * Workout-history imports. `run` is keyed on the RUN, because a run is what the
 * screen is looking at: an upload answers with one, and every later read — the
 * counts, the names still waiting, the sessions it produced — is a fresh read
 * of that same run. Its data is null when the server has no such run of this
 * user's, so "not here" is a cached answer like any other.
 *
 * `list` takes the filter, which is the whole of the list's question: the
 * cursor is the infinite query's page parameter, not part of the key, because
 * every page of one filter is one list read in one order.
 */
export const importKeys = {
  all: ["imports"] as const,
  runs: () => [...importKeys.all, "run"] as const,
  run: (runId: string) => [...importKeys.runs(), runId] as const,
  lists: () => [...importKeys.all, "list"] as const,
  list: (filter: WorkoutImportFilter) => [...importKeys.lists(), filter] as const,
};

/**
 * The inspiration inbox. `list` takes no argument: the inbox is one user's
 * whole queue in one order, and there is nothing to filter it by — a status
 * filter would be a slice of a list the screen already holds.
 */
export const inspirationKeys = {
  all: ["inspirations"] as const,
  lists: () => [...inspirationKeys.all, "list"] as const,
  list: () => [...inspirationKeys.lists()] as const,
  details: () => [...inspirationKeys.all, "detail"] as const,
  detail: (id: string) => [...inspirationKeys.details(), id] as const,
};
