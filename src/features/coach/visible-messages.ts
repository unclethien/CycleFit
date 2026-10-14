import type { CoachMessage } from "@/lib/coach/coach-client";

/**
 * The thread as a person should read it: a turn the coach could not answer is
 * dropped, question and all, once a later turn was answered.
 *
 * A failed or timed-out turn is an event, and the retry that followed settles
 * it — leaving the first attempt above the answer to the same question reads as
 * two questions and an apology. A turn nothing has answered since stays,
 * because it is the only account of what went wrong, and a cancelled turn
 * always stays: the user chose it, and it says so. Nothing is deleted; this
 * only decides what is drawn.
 */
export function visibleCoachMessages(messages: CoachMessage[]): CoachMessage[] {
  const lastAnswered = messages.findLastIndex(
    (message) => message.role === "assistant" && message.status === "completed",
  );
  if (lastAnswered < 0) return messages;

  const superseded = new Set(
    messages.flatMap((message, index) =>
      index < lastAnswered &&
      message.role === "assistant" &&
      (message.status === "failed" || message.status === "timeout")
        ? [message.requestId]
        : [],
    ),
  );
  return superseded.size === 0
    ? messages
    : messages.filter((message) => !superseded.has(message.requestId));
}
