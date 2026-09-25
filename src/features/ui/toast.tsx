"use client";

import { useUiState } from "./sheet-store";

/**
 * The one toast line, filled by `toast()` in the store and mounted once in
 * the signed-in layout.
 *
 * The region is always in the document, empty when idle, so a screen reader
 * has a live region to announce into before the first message arrives.
 */
export function Toast() {
  const { toastMessage } = useUiState();
  const shown = toastMessage !== "";
  return (
    <div
      id="toast"
      className="nx-toast"
      role="status"
      aria-live="polite"
      data-shown={shown}
      data-testid="toast"
    >
      {toastMessage}
    </div>
  );
}
