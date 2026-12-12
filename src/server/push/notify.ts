import "server-only";
import { after } from "next/server";

import type { PushMessage, PushTopic } from "@/lib/push/contract";
import { getPushSender } from "@/server/push/send";

/**
 * Fire-and-forget notification from a request path.
 *
 * Every trigger in this app runs inside a request, the reminder scheduler's
 * included (it calls a route for exactly that reason), which means every send
 * happens while somebody is waiting for a response. `after()` moves
 * it behind that response, and the failure is swallowed: a plan that was
 * drafted and stored must not report an error because a push service was
 * unreachable.
 *
 * The `try` around `after` is not defensive noise. `processInspiration` also
 * runs from a drain that may not be inside a request scope, where `after`
 * throws; missing the notification is the correct outcome there, and failing
 * the analysis that earned it is not.
 */
export function notifyLater(
  userId: string,
  topic: PushTopic,
  message: PushMessage,
  dedupeKey: string,
): void {
  const send = async (): Promise<void> => {
    try {
      await getPushSender().sendToUser(userId, topic, message, dedupeKey);
    } catch (error) {
      console.warn(`Push notification for "${topic}" could not be sent.`, error);
    }
  };

  try {
    after(send);
  } catch {
    // No request scope to attach to; the work this notification describes has
    // already succeeded and stays succeeded.
  }
}
