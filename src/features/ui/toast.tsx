"use client";

import { runToastAction, useUiState } from "./sheet-store";

/**
 * The one toast line, filled by `toast()` in the store and mounted once in
 * the signed-in layout.
 *
 * The region is always in the document, empty when idle, so a screen reader
 * has a live region to announce into before the first message arrives. A toast
 * that carries an action (an Undo) takes taps; every other one stays out of the
 * way of what is under it.
 */
export function Toast() {
  const { toastMessage, toastAction } = useUiState();
  const shown = toastMessage !== "";
  return (
    <div
      id="toast"
      className="nx-toast"
      role="status"
      aria-live="polite"
      data-shown={shown}
      data-actionable={toastAction !== null}
      data-testid="toast"
    >
      {toastMessage}
      {toastAction === null ? null : (
        <button
          type="button"
          className="nx-toast-act"
          data-testid="toast-action"
          onClick={runToastAction}
        >
          {toastAction.label}
        </button>
      )}
    </div>
  );
}
