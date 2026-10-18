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
 * The UI store: the open sheets, top-most last, and the one toast line.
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
};

export type UiState = {
  sheets: readonly SheetEntry[];
  toastMessage: string;
  toastAction: ToastAction | null;
};

export const TOAST_MS = 2200;
/** A toast carrying a button stays long enough to be read and then tapped. */
export const TOAST_ACTION_MS = 6000;

const INITIAL: UiState = { sheets: [], toastMessage: "", toastAction: null };

let state: UiState = INITIAL;
let nextId = 1;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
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

/**
 * One line, replaced (not queued) by the next call; gone after `TOAST_MS`, or
 * `TOAST_ACTION_MS` when it carries an action to take the change back.
 */
export function toast(message: string, action?: ToastAction): void {
  setState({ toastMessage: message, toastAction: action ?? null });
  if (toastTimer !== null) clearTimeout(toastTimer);
  toastTimer = setTimeout(
    () => {
      toastTimer = null;
      setState({ toastMessage: "", toastAction: null });
    },
    action ? TOAST_ACTION_MS : TOAST_MS,
  );
}

/**
 * Takes down a toast that offers to take a change back, and leaves any other
 * line alone. For a screen that is closing the door on the change: an Undo
 * left up after a workout finished would queue a set behind its finish, which
 * the server refuses.
 */
export function dismissActionToast(): void {
  if (state.toastAction === null) return;
  if (toastTimer !== null) clearTimeout(toastTimer);
  toastTimer = null;
  setState({ toastMessage: "", toastAction: null });
}

/** Runs the toast's action once and takes the toast down with it. */
export function runToastAction(): void {
  const action = state.toastAction;
  if (action === null) return;
  if (toastTimer !== null) clearTimeout(toastTimer);
  toastTimer = null;
  setState({ toastMessage: "", toastAction: null });
  action.run();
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
  if (toastTimer !== null) clearTimeout(toastTimer);
  toastTimer = null;
  if (state.sheets.length === 0 && state.toastMessage === "") return;
  setState({ sheets: [], toastMessage: "", toastAction: null });
}

/** Test seam: back to the empty store between cases. */
export function resetUi(): void {
  if (toastTimer !== null) clearTimeout(toastTimer);
  toastTimer = null;
  nextId = 1;
  state = INITIAL;
  for (const listener of listeners) listener();
}
