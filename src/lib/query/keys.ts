import type { ExerciseListParams } from "@/lib/exercises/list-params";

/**
 * Query-key factories (FRONTEND_DATA_ARCHITECTURE.md §2).
 *
 * Shape is always `all → lists → list(filters) → detail(id)` so invalidation
 * can target any level (§3). A key must include EVERY input that affects the
 * result — keying on a subset and re-filtering client-side reintroduces a
 * second, divergent notion of "what matches".
 *
 * Later phases add `sessionKeys`, `cycleKeys`, `planDraftKeys`,
 * `inspirationKeys` here in the same shape.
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
