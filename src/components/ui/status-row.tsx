"use client";

import { Button } from "@/components/nx";

export type StatusRowTone = "now" | "warn" | "failed";

export type StatusRowProps = {
  /** What is wrong, in one plain line. Empty or absent keeps the row out of the page. */
  message: string | null | undefined;
  /** `now` is work in flight, `warn` is waiting, `failed` needs a person. */
  tone?: StatusRowTone;
  /** The one thing to do about it. */
  action?: { label: string; onSelect: () => void; testId?: string };
  /** Defaults to `status-row`. */
  testId?: string;
};

/**
 * The one line a screen uses to say that something is wrong.
 *
 * Silent when nothing is: the row is absent and a healthy screen has no label
 * to read past. The live region itself is always mounted and empty, with the
 * row rendered inside it: a region that arrives already holding its text is
 * skipped by some screen readers, one that is filled after it exists is
 * announced. When there is something to say it is one line in one polite live
 * region, so a reader hears the change once. A screen that shows this row does
 * not also toast the same thing.
 */
export function StatusRow({
  message,
  tone = "warn",
  action,
  testId = "status-row",
}: StatusRowProps) {
  const text = message?.trim();

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="nx-statusrow-live"
    >
      {text ? (
        <div className="nx-statusrow" data-tone={tone} data-testid={testId}>
          <span className="nx-label" data-tone={tone}>
            <i />
            {text}
          </span>
          {action && (
            <Button
              variant="ghost"
              size="sm"
              data-testid={action.testId}
              onClick={action.onSelect}
            >
              {action.label}
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}
