import { NextResponse } from "next/server";

import { matchesSecret } from "@/server/auth/shared-secret";
import { env } from "@/server/env";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { listReminderRecipients } from "@/server/push/subscriptions";
import { notifyScheduledReminder } from "@/server/push/today-triggers";

/**
 * The workout-reminder scheduler (docs/PWA.md "Web Push").
 *
 * `scripts/push-reminders.sh` runs from the host's crontab every five minutes
 * and calls this from inside the web container, at 127.0.0.1:3000, with the
 * container's own `CRON_SECRET` as a bearer token. It is a route rather than a
 * script because the sends are queued with `after()`, which needs a request
 * scope: outside one the send is silently dropped.
 *
 * Guards, in this order:
 *   1. 404 while `CRON_SECRET` is unset, or push is off: the route does not
 *      exist on a deployment that has not asked for it.
 *   2. 404 for a request carrying `CF-Connecting-IP`. Cloudflare sets it on
 *      every request through the tunnel and a client cannot remove it, so a
 *      request through the public address never reaches the secret check. The
 *      host job connects to the container directly and never carries it.
 *   3. `enforceRateLimit`, like every write handler: the cross-site check and
 *      the limiter. The host job's bodiless POST passes the first (no body, no
 *      browser headers). It is counted together with every caller that shows
 *      no proxy headers, so anything else on the host's network that reaches
 *      the port lands in its bucket: the limiter slows guessing, and the
 *      secret's length is what keeps the route closed.
 *   4. The bearer token, compared in constant time: 401 when wrong or absent.
 *
 * Then a bounded batch of users who turned the reminder on and have a
 * subscription is evaluated, one at a time. The answer means "evaluated and
 * queued": the sends run after the response, and their failures are logged by
 * the sender.
 */

export const dynamic = "force-dynamic";

/**
 * How many people one run looks at. Far above any household instance; a run
 * that fills it says so in the log, because everyone past it would be skipped.
 */
const REMINDER_BATCH_SIZE = 500;

function notFound(): NextResponse {
  return apiError("not_found", "Not found.");
}

/** The token from `Authorization: Bearer <token>`, or undefined. */
function bearerToken(request: Request): string | undefined {
  const header = request.headers.get("authorization") ?? "";
  return /^Bearer +(\S+)$/i.exec(header)?.[1];
}

export async function POST(request: Request): Promise<NextResponse> {
  if (env.CRON_SECRET === undefined || !env.ENABLE_PUSH) return notFound();

  if (request.headers.has("cf-connecting-ip")) return notFound();

  const limited = enforceRateLimit(request, "push-reminders", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  if (!matchesSecret(env.CRON_SECRET, bearerToken(request))) {
    return apiError("unauthorized", "A valid scheduler token is required.", {
      headers: { "WWW-Authenticate": "Bearer" },
    });
  }

  const now = new Date();

  let recipients: string[];
  try {
    recipients = await listReminderRecipients(REMINDER_BATCH_SIZE);
  } catch (error) {
    console.error("The reminder scheduler could not read who to remind.", error);
    return apiError("internal_error", "Could not read who to remind.");
  }

  if (recipients.length === REMINDER_BATCH_SIZE) {
    console.warn(
      `The reminder scheduler reached its batch of ${String(REMINDER_BATCH_SIZE)} users; anyone after them was not evaluated.`,
    );
  }

  let evaluated = 0;
  let failed = 0;
  for (const userId of recipients) {
    try {
      await notifyScheduledReminder(userId, now);
      evaluated += 1;
    } catch (error) {
      // One person's unreadable plan must not cost everyone after them their
      // reminder; the failure is counted in the answer and logged here.
      failed += 1;
      console.error(`The reminder for user ${userId} could not be evaluated.`, error);
    }
  }

  return NextResponse.json({ evaluated, failed });
}
