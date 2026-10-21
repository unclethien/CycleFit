/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/store/useUI.js), licensed AGPL-3.0-or-later; see NOTICE.md.
 * Adapted: the sheet stack and the toast only (openGym's rest and work timers
 * live in CycleFit's own `features/workouts/timer-bar.tsx`), and the store is a
 * module singleton read through `useSyncExternalStore` rather than Zustand.
 */
import { useSyncExternalStore } from "react";
import type { ReactNode } from "react";

/**
 * The UI store: the open sheets, top-most last, and the toast line with the
 * lines waiting behind it.
 *
 * A module singleton rather than React context so a control (`SelectRow`) or
 * a mutation callback can open a sheet or show a toast without being handed
 * a hook result first. `<Sheets />` and `<Toast />` in the signed-in layout are
 * the only readers.
 */

export type SheetKind = "sheet" | "center";

/** Renders the sheet body; `close` dismisses this sheet only. */
export type SheetRender = (close: () => void) => ReactNode;

export type SheetEntry = {
  id: number;
  render: SheetRender;
  kind: SheetKind;
  /** A locked sheet ignores the backdrop, Escape and swipe; only its own buttons close it. */
  locked: boolean;
  /**
   * The dialog's accessible name, for a body with no heading. Without it the
   * host names the dialog after the first heading inside it.
   */
  title?: string;
};

export type SheetOptions = {
  kind?: SheetKind;
  locked?: boolean;
  title?: string;
};

export type SheetHandle = {
  id: number;
  close: () => void;
  lock: (locked: boolean) => void;
  /**
   * Replaces this sheet's body with one built from fresher values.
   *
   * The store keeps the closure it was handed, and `<Sheets />` re-runs it only
   * when the store itself changes — so a sheet opened from a screen's render
   * reports the state of that render for as long as it is open, however far the
   * screen moves on behind it. An opener whose sheet displays live data
   * re-registers the body when that data changes; the sheet keeps its own React
   * state across the swap, because neither the element's type nor its place in
   * the stack changes. A closed sheet ignores this.
   */
  update: (render: SheetRender) => void;
};

/** One button on a toast, for a change the person may want to take back. */
export type ToastAction = {
  label: string;
  /** Runs once; the toast goes with the tap. */
  run: () => void;
  /**
   * Names the thing this action takes back (`set-untick:<id>`). A newer toast
   * with the same key replaces the older one, held or not, and
   * `dismissToastKey` takes the action away once the change is no longer there
   * to take back. Without a key, an action toast is never replaced by another.
   */
  key?: string;
};

export type UiState = {
  sheets: readonly SheetEntry[];
  /** The line on screen; empty when nothing is said. */
  toastMessage: string;
  toastAction: ToastAction | null;
  /** Changes with every line shown, so a repeat of the same words is a new line. */
  toastId: number;
};

/** A plain line stays up for this long, plus `TOAST_WORD_MS` per word. */
export const TOAST_FLOOR_MS = 1800;
/** A toast carrying a button stays long enough to be read and then tapped. */
export const TOAST_ACTION_FLOOR_MS = 5000;
export const TOAST_WORD_MS = 250;
export const TOAST_MAX_MS = 12000;
/** Least time a toast keeps once a finger, pointer or focus has left it. */
export const TOAST_RESUME_MS = 2000;
/**
 * A plain line pushed aside by an action toast comes back only if at least this
 * much of it was left; a line about to end would only flash in and out.
 */
const TOAST_REQUEUE_MS = 1500;
/** Waiting lines beyond this drop the plain line first, then the oldest action. */
const TOAST_QUEUE_MAX = 4;

/** How long a line stays: a floor, plus reading time for every word on it. */
export function toastDurationMs(message: string, action?: ToastAction | null): number {
  const words = `${message} ${action?.label ?? ""}`.split(/\s+/).filter(Boolean).length;
  const floor = action ? TOAST_ACTION_FLOOR_MS : TOAST_FLOOR_MS;
  return Math.min(TOAST_MAX_MS, floor + words * TOAST_WORD_MS);
}

type ToastEntry = {
  id: number;
  message: string;
  action: ToastAction | null;
  /** Time still to run; only meaningful while the entry is not ticking. */
  remainingMs: number;
};

const INITIAL: UiState = {
  sheets: [],
  toastMessage: "",
  toastAction: null,
  toastId: 0,
};

let state: UiState = INITIAL;
let nextId = 1;
let nextToastId = 1;
let current: ToastEntry | null = null;
let queue: ToastEntry[] = [];
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let toastStartedAt = 0;
let toastPaused = false;
const listeners = new Set<() => void>();

function setState(patch: Partial<UiState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = (): UiState => state;
// The server never has a sheet open; sharing `INITIAL` keeps hydration quiet.
const getServerSnapshot = (): UiState => INITIAL;

export function useUiState(): UiState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export function getUiState(): UiState {
  return state;
}

export function openSheet(
  render: SheetRender,
  { kind = "sheet", locked = false, title }: SheetOptions = {},
): SheetHandle {
  const id = nextId++;
  const entry: SheetEntry = { id, render, kind, locked };
  // A blank title names nothing, so the heading is looked for instead.
  if (title !== undefined && title.trim() !== "") entry.title = title;
  setState({ sheets: [...state.sheets, entry] });
  return {
    id,
    close: () => closeSheet(id),
    lock: (value) => patchSheet(id, { locked: value }),
    update: (value) => patchSheet(id, { render: value }),
  };
}

/**
 * One field of one open sheet. A sheet already closed — by its own button, the
 * backdrop or Escape, none of which go through the handle — is left alone rather
 * than reopened, and costs no re-render.
 */
function patchSheet(id: number, patch: Partial<SheetEntry>): void {
  if (!state.sheets.some((sheet) => sheet.id === id)) return;

  setState({
    sheets: state.sheets.map((sheet) =>
      sheet.id === id ? { ...sheet, ...patch } : sheet,
    ),
  });
}

export function closeSheet(id: number): void {
  if (!state.sheets.some((sheet) => sheet.id === id)) return;
  setState({ sheets: state.sheets.filter((sheet) => sheet.id !== id) });
}

export function closeAll(): void {
  if (state.sheets.length === 0) return;
  setState({ sheets: [] });
}

function publishToast(): void {
  setState({
    toastMessage: current?.message ?? "",
    toastAction: current?.action ?? null,
    toastId: current?.id ?? 0,
  });
}

/** Stops the clock and keeps what was left of it on the line. */
function stopToastClock(): void {
  if (toastTimer === null) return;
  clearTimeout(toastTimer);
  toastTimer = null;
  if (current !== null) {
    current.remainingMs = Math.max(
      0,
      current.remainingMs - (Date.now() - toastStartedAt),
    );
  }
}

function startToastClock(): void {
  if (current === null || toastPaused) return;
  toastStartedAt = Date.now();
  toastTimer = setTimeout(() => {
    toastTimer = null;
    current = null;
    showNextToast();
  }, current.remainingMs);
}

/** Puts the next waiting line on screen, or clears the region. */
function showNextToast(): void {
  current = queue.shift() ?? null;
  toastPaused = false;
  publishToast();
  startToastClock();
}

/** Back to nothing said, without telling anyone; the caller publishes. */
function dropToasts(): void {
  if (toastTimer !== null) clearTimeout(toastTimer);
  toastTimer = null;
  toastPaused = false;
  current = null;
  queue = [];
}

/**
 * The queue is newest action first, then the one plain line (if any). Over the
 * cap the plain line goes, then the oldest action, which is the last entry.
 */
function trimQueue(): void {
  while (queue.length > TOAST_QUEUE_MAX) {
    const plain = queue.findIndex((entry) => entry.action === null);
    queue.splice(plain === -1 ? queue.length - 1 : plain, 1);
  }
}

/** Parks the line that was on screen (its clock already stopped) for later. */
function setAside(entry: ToastEntry): void {
  if (entry.action === null) {
    if (entry.remainingMs >= TOAST_REQUEUE_MS) queue.push(entry);
    return;
  }
  // The person may have been about to tap it: give it time to be reached again.
  entry.remainingMs = Math.max(entry.remainingMs, TOAST_RESUME_MS);
  queue.unshift(entry);
}

/**
 * Says one line. A toast carrying an action to take a change back is never
 * replaced by a plain line (a PR, "Saved"): the plain line waits behind it,
 * and a newer plain line replaces an older one still waiting. A plain line on
 * screen is replaced by the next plain line, since it says what just happened
 * and the one before it is stale. An action toast goes up at once, over
 * whatever is showing; a plain line it pushed aside keeps the head of the
 * queue and comes back with the time it had left. The exception is a toast
 * someone is holding (finger, pointer, focus): a button never moves under a
 * tap, so a newcomer waits.
 *
 * Two actions that take back different changes both stay: each is a distinct
 * change and the older is still meaningful, so the newer shows first and the
 * older after it. One that takes back the same thing (same `key`) replaces the
 * older, wherever it is, even on screen and held: it takes back the same
 * change, so the button that was reached for is replaced by an equal one.
 * Each line stays `toastDurationMs` long.
 *
 * A plain line pushed aside returns after every waiting action, with the time
 * it had left, and only if that was at least `TOAST_REQUEUE_MS`; otherwise it
 * is dropped. A pushed-aside action is topped up to `TOAST_RESUME_MS`.
 */
export function toast(message: string, action?: ToastAction): void {
  const entry: ToastEntry = {
    id: nextToastId++,
    message,
    action: action ?? null,
    remainingMs: toastDurationMs(message, action),
  };
  const key = action?.key;
  if (key !== undefined) {
    queue = queue.filter((waiting) => waiting.action?.key !== key);
  }

  if (current === null) {
    current = entry;
    toastPaused = false;
    publishToast();
    startToastClock();
    return;
  }

  if (action === undefined) {
    if (current.action === null) {
      // A plain line says what just happened; the one before it is stale.
      if (current.message === message) return;
      stopToastClock();
      queue = queue.filter((waiting) => waiting.action !== null);
      current = entry;
      toastPaused = false;
      publishToast();
      startToastClock();
      return;
    }
    // Behind an action toast one plain line waits: the newest.
    queue = queue.filter((waiting) => waiting.action !== null);
    queue.push(entry);
    trimQueue();
    return;
  }

  const sameThing = key !== undefined && current.action?.key === key;
  if (toastPaused && current.action !== null && !sameThing) {
    // Newest first, and ahead of the plain line that may be waiting.
    queue.unshift(entry);
    trimQueue();
    return;
  }

  stopToastClock();
  if (!sameThing) setAside(current);
  current = entry;
  toastPaused = false;
  trimQueue();
  publishToast();
  startToastClock();
}

/**
 * Takes down every toast that offers to take a change back, the one on screen
 * and the ones waiting, and leaves the plain lines alone. For a screen that is
 * closing the door on the change: an Undo left up after a workout finished
 * would queue a set behind its finish, which the server refuses.
 */
export function dismissActionToast(): void {
  dismissMatching(() => true);
}

/**
 * Takes away the action that names `key`, now or when its turn comes. For a
 * change that has since been made some other way: a set unticked and then
 * ticked by hand has nothing left for "Tick again" to do.
 */
export function dismissToastKey(key: string): void {
  dismissMatching((action) => action.key === key);
}

/**
 * As `dismissToastKey`, for every action whose key starts with `prefix`: a
 * change that voids a whole family of undos (a set added where removed ones
 * would put theirs back).
 */
export function dismissToastKeyPrefix(prefix: string): void {
  dismissMatching((action) => action.key?.startsWith(prefix) === true);
}

function dismissMatching(matches: (action: ToastAction) => boolean): void {
  queue = queue.filter((entry) => entry.action === null || !matches(entry.action));
  if (current?.action == null || !matches(current.action)) return;
  stopToastClock();
  showNextToast();
}

/** Runs the toast's action once and takes the toast down with it. */
export function runToastAction(): void {
  const action = current?.action;
  if (action == null) return;
  stopToastClock();
  showNextToast();
  action.run();
}

/**
 * Stops the clock while someone is reading or reaching for the toast. A
 * toast with nobody holding it is the only one that expires.
 */
export function pauseToast(): void {
  if (current === null || toastPaused) return;
  stopToastClock();
  toastPaused = true;
}

/** Restarts the clock, with at least `TOAST_RESUME_MS` left to act in. */
export function resumeToast(): void {
  if (current === null || !toastPaused) return;
  toastPaused = false;
  current.remainingMs = Math.max(current.remainingMs, TOAST_RESUME_MS);
  startToastClock();
}

/**
 * Nothing open and nothing said, for an account change.
 *
 * Every sheet holds a closure its opener rendered for the departing account —
 * that account's values, its query client, its handlers — and the toast is a
 * line some continuation wrote for it. The screens that opened them are
 * remounted for the next account; these would not be, so they go here. Ids
 * keep counting, so a handle the departing screens still hold closes nothing
 * the next account opens.
 */
export function clearAccountUi(): void {
  dropToasts();
  if (state.sheets.length === 0 && state.toastMessage === "") return;
  setState({ sheets: [], toastMessage: "", toastAction: null, toastId: 0 });
}

/** Test seam: back to the empty store between cases. */
export function resetUi(): void {
  dropToasts();
  nextId = 1;
  nextToastId = 1;
  state = INITIAL;
  for (const listener of listeners) listener();
}
