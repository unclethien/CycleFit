import type { InspirationListItem } from "@/lib/inspiration/contract";

type Entry = Pick<InspirationListItem, "status" | "needsUpload">;

/** Where a saved clip is, drawn as a run's status icon. */
export type RunState =
  "queued" | "working" | "attention" | "approved" | "rejected" | "failed";

/**
 * The icon an entry's status takes. Needing an upload is "attention", the
 * same as needing a review: both wait on the reader, not on the queue.
 */
export function runState(entry: Entry): RunState {
  if (entry.needsUpload && entry.status === "pending") return "attention";
  switch (entry.status) {
    case "pending":
      return "queued";
    case "processing":
      return "working";
    case "needs_review":
      return "attention";
    case "approved":
      return "approved";
    case "rejected":
      return "rejected";
    case "failed":
      return "failed";
  }
}

/**
 * A 16px status icon, as a CI run draws one. Never the only carrier of the
 * status: the word is always beside it, so the icon is hidden from assistive
 * technology.
 */
export function RunIcon({ state }: { state: RunState }) {
  return (
    <svg
      className="nx-run-icon"
      data-state={state}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
    >
      {state === "queued" ? <circle cx="8" cy="8" r="6" /> : null}
      {state === "working" ? (
        <>
          <circle cx="8" cy="8" r="6" opacity=".3" />
          <path d="M8 2a6 6 0 0 1 6 6" />
        </>
      ) : null}
      {state === "attention" ? (
        <>
          <path d="M8 2.2 14.3 13.5H1.7Z" />
          <path d="M8 6.5v3M8 11.6v.1" />
        </>
      ) : null}
      {state === "approved" ? (
        <>
          <circle cx="8" cy="8" r="6.5" />
          <path d="m5.2 8.2 1.9 1.9 3.8-3.9" />
        </>
      ) : null}
      {state === "rejected" ? (
        <>
          <circle cx="8" cy="8" r="6" />
          <path d="m3.8 12.2 8.4-8.4" />
        </>
      ) : null}
      {state === "failed" ? (
        <>
          <circle cx="8" cy="8" r="6.5" />
          <path d="m5.6 5.6 4.8 4.8M10.4 5.6l-4.8 4.8" />
        </>
      ) : null}
    </svg>
  );
}
