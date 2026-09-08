import { useSyncExternalStore } from "react";

/**
 * Whether the coach's panel is open, and what it was opened about.
 *
 * A module singleton read through `useSyncExternalStore`, like the sheet store:
 * the entry cards on Today, the plan list and a cycle open the panel from a
 * click handler, without being handed a hook result first, and the dock in the
 * `(app)` layout is the only reader.
 *
 * The panel itself is not in here. It stays mounted while minimized, so the
 * draft, the reply being generated and a pending review are React state in the
 * conversation and survive without any of it being copied out. What the store
 * carries is the one bit the bubble needs — open or minimized — plus the cycle
 * a new thread should be given as context, and whether the conversation is
 * holding a review the user has not settled.
 */

export type CoachPanelState = {
  open: boolean;
  /** The cycle the panel was last opened from; thread context for a new thread. */
  cycleId: string | null;
  /** A proposal the conversation is offering, so the bubble can say so. */
  pendingProposal: boolean;
};

/** Minimized, with nothing pending: the server's answer, and a fresh tab's. */
const CLOSED: CoachPanelState = { open: false, cycleId: null, pendingProposal: false };

/**
 * Open/minimized survives a reload, per tab.
 *
 * `sessionStorage` rather than `localStorage`: this is where one tab left the
 * panel, not a saved preference. Only `open` is stored — a pending review is
 * conversation state that a reload really does lose (the server carries the
 * request, not its preview), and claiming otherwise on the bubble would promise
 * a card that is no longer there.
 */
const STORAGE_KEY = "cyclefit.coach-panel";

let state: CoachPanelState = CLOSED;
let restored = false;
const listeners = new Set<() => void>();

function setState(patch: Partial<CoachPanelState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Storage is read once, on the first client snapshot, and the result is kept in
 * the same object identity afterwards — a snapshot that built a new object per
 * call would re-render forever.
 */
function getSnapshot(): CoachPanelState {
  if (!restored) {
    restored = true;
    if (readStoredOpen()) state = { ...state, open: true };
  }
  return state;
}

// The server has no session storage and no panel open; the client's first
// answer may differ, which the store API allows without a hydration mismatch.
const getServerSnapshot = (): CoachPanelState => CLOSED;

export function useCoachPanel(): CoachPanelState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export function getCoachPanel(): CoachPanelState {
  return state;
}

/**
 * Opens the panel, optionally naming the cycle it was opened about.
 *
 * A call with no cycle — the bubble — leaves the last context in place rather
 * than clearing it: reopening from the bubble is the same conversation, and the
 * cycle it was started about has not stopped being the subject.
 */
export function openCoach(cycleId?: string): void {
  restored = true;
  setState({ open: true, cycleId: cycleId ?? state.cycleId });
  writeStoredOpen(true);
}

export function minimizeCoach(): void {
  restored = true;
  // Storage is cleared even when the panel is already minimized, so what a
  // reload restores can never disagree with what is on screen.
  writeStoredOpen(false);
  if (state.open) setState({ open: false });
}

export function setCoachProposalPending(pending: boolean): void {
  if (state.pendingProposal === pending) return;
  setState({ pendingProposal: pending });
}

function readStoredOpen(): boolean {
  try {
    return sessionStorage.getItem(STORAGE_KEY) === "open";
  } catch {
    // Private-mode Safari and storage-blocked embeddings throw on access; the
    // panel is simply minimized, which is the safe answer.
    return false;
  }
}

function writeStoredOpen(open: boolean): void {
  try {
    if (open) sessionStorage.setItem(STORAGE_KEY, "open");
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Not being able to remember this is not worth failing a click over.
  }
}

/** Test seam: back to a minimized panel, with nothing remembered. */
export function resetCoachPanel(): void {
  state = CLOSED;
  restored = false;
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing was stored if storage is unavailable.
  }
  for (const listener of listeners) listener();
}
