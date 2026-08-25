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
