import { Icon } from "@/components/icon";

/**
 * The "Imported" chip on a workout that came out of an export file.
 *
 * Its own component because it belongs on every list that shows sessions, and
 * the sentence it stands for matters more than the word: a reader comparing two
 * weeks needs to know which of them the app watched happen. An imported
 * workout carries only what the exporting app recorded — no check-in, no pain
 * flag, no rest timings — so a gap in it is a gap in the file rather than a
 * workout that went badly.
 *
 * The accessible name is the sentence, not the word, for the same reason the
 * pain chip's is: a screen reader should hear what the chip means.
 */
export function ImportedChip({ sessionId }: { sessionId: string }) {
  return (
    <span
      className="nx-label"
      data-testid={`history-imported-${sessionId}`}
      aria-label="Imported from a history file"
    >
      <Icon name="upload" aria-hidden="true" />
      Imported
    </span>
  );
}
