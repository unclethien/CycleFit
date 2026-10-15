/**
 * The walk order a person chose for one workout, kept for the tab's lifetime.
 *
 * `sessionStorage` rather than the queue on purpose: where someone chose to go
 * next is no record of the workout, and a write for it would be an operation
 * that exists only to remember a preference. The cost is that a closed tab
 * forgets it, and the plan's order is the right place to start again. Keyed by
 * the workout's id so one workout's order can never reach another, and removed
 * when that workout is finished or discarded.
 */

export type WalkChoice = { order: string[]; skipped: string[] };

export const NO_WALK_CHOICE: WalkChoice = { order: [], skipped: [] };

const keyFor = (sessionId: string): string => `cyclefit:walk-order:${sessionId}`;

/** Private browsing and blocked storage both throw; the workout works without it. */
function store(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

export function readWalkChoice(sessionId: string): WalkChoice {
  try {
    const raw = store()?.getItem(keyFor(sessionId));
    if (raw === null || raw === undefined) return NO_WALK_CHOICE;

    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return NO_WALK_CHOICE;

    const { order, skipped } = parsed as Record<string, unknown>;
    return isStrings(order) && isStrings(skipped) ? { order, skipped } : NO_WALK_CHOICE;
  } catch {
    return NO_WALK_CHOICE;
  }
}

export function writeWalkChoice(sessionId: string, choice: WalkChoice): void {
  try {
    store()?.setItem(keyFor(sessionId), JSON.stringify(choice));
  } catch {
    // Full or blocked storage costs the order its memory, nothing else.
  }
}

export function clearWalkChoice(sessionId: string): void {
  try {
    store()?.removeItem(keyFor(sessionId));
  } catch {
    // Nothing was stored that could outlive the workout.
  }
}
