"use client";

import type { ReactNode } from "react";

import { Button } from "@/components/nx";
import { openSheet, type SheetHandle } from "@/features/ui/sheet-store";

/**
 * A yes/no question in a centre sheet, for an act that is easy to do by
 * accident and awkward to take back: the answer to "are you sure?" is one tap
 * either way, and "keep" is the one that takes the focus.
 *
 * Opened from a handler rather than mounted, like every other sheet, so the
 * caller keeps no state for it. `onConfirm` runs after the sheet has closed. The
 * handle comes back for a caller that has to know whether the question is still
 * open, such as one that must not ask it twice.
 */
export function openConfirm(input: {
  title: string;
  /** Text, or a component that reads live state while the sheet is open. */
  body: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  /** Prefix of the two buttons' test ids: `<id>-confirm` and `<id>-cancel`. */
  testId: string;
  /** The act destroys or discards something, so the confirm button is the red one. */
  danger?: boolean;
  onConfirm: () => void;
}): SheetHandle {
  return openSheet(
    (close) => (
      <div className="grid gap-4" data-testid={input.testId}>
        <div>
          <h3>{input.title}</h3>
          <p className="text-[length:var(--nx-fs-secondary)] leading-normal text-nx-muted">
            {input.body}
          </p>
        </div>
        <div className="grid gap-2">
          <Button
            variant={input.danger ? "danger" : "primary"}
            className="w-full"
            data-testid={`${input.testId}-confirm`}
            onClick={() => {
              close();
              input.onConfirm();
            }}
          >
            {input.confirmLabel}
          </Button>
          <Button
            variant="ghost"
            className="w-full"
            data-autofocus
            data-testid={`${input.testId}-cancel`}
            onClick={close}
          >
            {input.cancelLabel}
          </Button>
        </div>
      </div>
    ),
    { kind: "center" },
  );
}
