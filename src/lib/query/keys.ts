import type { ExerciseListParams } from "@/lib/exercises/list-params";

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
 */
export const coachKeys = {
  all: ["coach"] as const,
  lists: () => [...coachKeys.all, "list"] as const,
  threads: () => [...coachKeys.all, "thread"] as const,
  thread: (threadId: string) => [...coachKeys.threads(), threadId] as const,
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
