/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/Toast.jsx), licensed AGPL-3.0-or-later; see NOTICE.md.
 * Adapted: a live region so the line is announced, not only shown.
 */
"use client";

import { useUiState } from "./sheet-store";

/** The one toast line; `toast()` in the store fills it. Mounted once, in the layout. */
export function Toast() {
  const { toastMessage } = useUiState();
  return (
    <div
      id="toast"
      role="status"
      aria-live="polite"
      className={toastMessage ? "show" : ""}
      data-testid="toast"
    >
      {toastMessage}
    </div>
  );
}
