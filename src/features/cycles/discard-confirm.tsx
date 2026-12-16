"use client";

import { useState } from "react";

import { Button, FieldError } from "@/components/nx";

/**
 * The discard confirm keeps its own error line: the sheet renders outside the
 * editor's tree, so the mutation's `isError` cannot reach it as a prop.
 */
export function DiscardConfirm({
  onConfirm,
  close,
  reviewDraft = false,
}: {
  onConfirm: () => Promise<unknown>;
  close: () => void;
  /** A draft proposed from a cycle review: rejecting it is a decision. */
  reviewDraft?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="grid gap-4" data-testid="delete-cycle-confirm">
      <div>
        <h3>{reviewDraft ? "Reject this plan?" : "Discard this draft?"}</h3>
        <p className="text-[length:var(--nx-fs-secondary)] leading-normal text-nx-muted">
          The cycle and every day on it are removed. Nothing has been logged against a
          draft, so there is nothing else to lose.
          {reviewDraft
            ? " The cycle you finished stays measured, and you can plan the next one again from its review."
            : ""}
        </p>
      </div>
      <FieldError message={error ?? undefined} testId="delete-error" />
      <div className="grid gap-2">
        <Button
          variant="danger"
          icon="trash"
          className="w-full"
          disabled={busy}
          data-testid="delete-cycle-confirmed"
          onClick={() => {
            setBusy(true);
            setError(null);
            onConfirm()
              .then(() => close())
              .catch((cause: unknown) => {
                setError(cause instanceof Error ? cause.message : "Could not discard.");
                setBusy(false);
              });
          }}
        >
          {busy ? "Discarding…" : "Discard"}
        </Button>
        <Button
          variant="ghost"
          className="w-full"
          onClick={close}
          data-autofocus
          data-testid="delete-cycle-cancel"
        >
          Keep it
        </Button>
      </div>
    </div>
  );
}
