"use client";

import { Fragment, useEffect, useRef } from "react";
import type { FocusEvent } from "react";
import { pauseToast, resumeToast, runToastAction, useUiState } from "./sheet-store";

/**
 * The one toast line, filled by `toast()` in the store and mounted once in
 * the signed-in layout.
 *
 * The region is always in the document, empty when idle, so a screen reader
 * has a live region to announce into before the first message arrives. It is
 * atomic and each line is its own keyed fragment, so a line and its button are
 * read once together, and a repeat of the same words is read again. A toast that
 * carries an action (an Undo) takes taps on its button only; the rest of it,
 * like every other toast, stays out of the way of what is under it.
 *
 * While a finger, pointer or keyboard focus is on a toast it does not expire,
 * so a button is never taken away mid-reach; the clock restarts when the last
 * of them lets go.
 */
export function Toast() {
  const { toastMessage, toastAction, toastId } = useUiState();
  const shown = toastMessage !== "";

  // Who is holding the toast right now. A new line starts unheld: the store
  // restarts the clock for it, and the element that was held may be gone.
  const holds = useRef(new Set<"focus" | "pointer" | "touch">());
  useEffect(() => {
    holds.current.clear();
  }, [toastId]);

  function hold(by: "focus" | "pointer" | "touch", on: boolean): void {
    if (on) holds.current.add(by);
    else holds.current.delete(by);
    if (holds.current.size > 0) pauseToast();
    else resumeToast();
  }

  function leaveFocus(event: FocusEvent<HTMLDivElement>): void {
    // Focus moving between things inside the toast is not letting go.
    if (
      event.relatedTarget instanceof Node &&
      event.currentTarget.contains(event.relatedTarget)
    ) {
      return;
    }
    hold("focus", false);
  }

  return (
    <div
      id="toast"
      className="nx-toast"
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-shown={shown}
      data-actionable={toastAction !== null}
      data-testid="toast"
      onFocus={() => hold("focus", true)}
      onBlur={leaveFocus}
      onPointerEnter={() => hold("pointer", true)}
      onPointerLeave={() => hold("pointer", false)}
      onPointerCancel={() => hold("pointer", false)}
      onTouchStart={() => hold("touch", true)}
      onTouchEnd={() => hold("touch", false)}
      onTouchCancel={() => hold("touch", false)}
    >
      {shown ? (
        <Fragment key={toastId}>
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
        </Fragment>
      ) : null}
    </div>
  );
}
