import { useSyncExternalStore } from "react";

import { readUserIdCookie } from "@/lib/auth/user-cookie";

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
 * a new thread should be given as context, whether the conversation is holding
 * a review the user has not settled, and the `/coach` route's registration.
 *
 * The route registration is here rather than in props because the two ends are
 * siblings: the page is inside the layout's children and the host is beside
 * them, so the only thing they can hand each other is this. What it carries is
 * what only the server knew — the verified account, the coach's name and
 * whether this deployment has a model — and its presence is what tells the host
 * to present itself as the whole screen instead of a panel.
 */

/** What `/coach` verified on the server, for the host to present. */
export type CoachRouteEntry = {
  userId: string;
  coachName: string;
  aiEnabled: boolean;
};

export type CoachPanelState = {
  open: boolean;
  /** The cycle the panel was last opened from; thread context for a new thread. */
  cycleId: string | null;
  /** A proposal the conversation is offering, so the bubble can say so. */
  pendingProposal: boolean;
  /** Set while the `/coach` route is mounted; null everywhere else. */
  route: CoachRouteEntry | null;
};

/** Minimized, with nothing pending: the server's answer, and a fresh tab's. */
const CLOSED: CoachPanelState = {
  open: false,
  cycleId: null,
  pendingProposal: false,
  route: null,
};

/**
 * Open/minimized survives a reload, per tab.
 *
 * `sessionStorage` rather than `localStorage`: this is where one tab left the
 * panel, not a saved preference. Only `open` is stored — a pending review is
 * conversation state that a reload really does lose (the server carries the
 * request, not its preview), and claiming otherwise on the bubble would promise
 * a card that is no longer there.
 *
 * A tab outlives its accounts, so what is stored is the account the panel was
 * left open for, and a reload reopens it only when the companion cookie — the
 * owner the account provider starts the next document from — still names that
 * account. A value written before this recorded an account restores nothing.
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

/**
 * `/coach` announcing itself, with the facts only the server render had.
 *
 * Arriving there closes the panel, in memory and in storage. The page is the
 * conversation now, so a panel left marked open would spring back over the
 * next screen the moment the route is left, and over every reload after it.
 * The conversation itself is untouched: it is the same subtree either way.
 *
 * Idempotent by value: the route re-registers on every one of its own renders,
 * and a store write per render is a loop rather than an update.
 */
export function enterCoachRoute(entry: CoachRouteEntry): void {
  const current = state.route;
  if (
    current !== null &&
    current.userId === entry.userId &&
    current.coachName === entry.coachName &&
    current.aiEnabled === entry.aiEnabled
  ) {
    return;
  }
  restored = true;
  writeStoredOpen(false);
  setState({ route: entry, open: false });
}

/** Leaving `/coach`. The conversation is not touched; only its framing. */
export function leaveCoachRoute(): void {
  if (state.route === null) return;
  setState({ route: null });
}

/**
 * Back to a closed panel about nothing, for a different account.
 *
 * Called when the host's identity changes. The route registration is left
 * alone: it belongs to whichever page is mounted, and that page re-registers
 * for the account it verified.
 */
export function resetCoachContext(): void {
  writeStoredOpen(false);
  if (state.open || state.cycleId !== null || state.pendingProposal) {
    setState({ open: false, cycleId: null, pendingProposal: false });
  }
}

/**
 * Everything back to a fresh tab's, for an account change: closed, about no
 * cycle, nothing pending, nothing stored — and no route registration.
 *
 * Unlike `resetCoachContext`, this runs the moment the account changes rather
 * than when the host next renders, and it takes the route too. The `/coach`
 * page that registered it belongs to the departing account's tree; the host
 * of the next tree renders before that page's cleanup runs, and must not
 * start from the departing account's id. A `/coach` page mounted for the next
 * account registers itself again.
 */
export function resetCoachForAccountChange(): void {
  restored = true;
  writeStoredOpen(false);
  if (
    state.open ||
    state.cycleId !== null ||
    state.pendingProposal ||
    state.route !== null
  ) {
    setState(CLOSED);
  }
}

function readStoredOpen(): boolean {
  try {
    const owner = readUserIdCookie();
    return owner !== null && sessionStorage.getItem(STORAGE_KEY) === owner;
  } catch {
    // Private-mode Safari and storage-blocked embeddings throw on access; the
    // panel is simply minimized, which is the safe answer.
    return false;
  }
}

function writeStoredOpen(open: boolean): void {
  try {
    const owner = open ? readUserIdCookie() : null;
    if (owner !== null) sessionStorage.setItem(STORAGE_KEY, owner);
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
