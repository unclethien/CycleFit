import { z } from "zod";

import { localDateSchema } from "@/lib/workouts/operations";

/**
 * The wire contract for reading one day's check-in back
 * (`GET /api/checkins/[date]`, docs/OFFLINE_SYNC.md §2).
 *
 * One module for both ends, like the operation schema: the Route Handler
 * validates its path parameter with `checkinDateSchema`, and the browser parses
 * the answer with `checkinReadSchema` rather than casting it — a response is an
 * untrusted boundary too, and a shape this build cannot read has to become "not
 * known" rather than a form seeded with `undefined`.
 *
 * Browser-bundled, so no `server-only` and no Drizzle import.
 */

/**
 * A real calendar day, spelled exactly `YYYY-MM-DD`, and not before year one.
 *
 * The same rule the check-in operation's own `date` is held to, so a day this
 * route refuses is a day no check-in could have been saved for; see
 * `localDateSchema` for why the floor exists. A caller's mistake has to be the
 * caller's 400, not the database's 500.
 */
export const checkinDateSchema = localDateSchema;

/** Energy, soreness and sleep quality share the check-in's 1-5 scale. */
const fivePointAnswer = z.int().min(1).max(5).nullable();

/**
 * What the day's `daily_checkins` row says, field by field.
 *
 * Every field is present and nullable: a stored null is an answer ("not sore"),
 * and the whole object being null is the separate fact that no check-in row
 * exists for the day. Neither is "not known" — that is a state only the client
 * can be in, when it could not ask.
 */
export const checkinAnswersSchema = z.object({
  energy: fivePointAnswer,
  soreness: fivePointAnswer,
  sleepQuality: fivePointAnswer,
  notes: z.string().nullable(),
});

export const checkinReadSchema = z.object({
  /** Echoed so a caller can refuse an answer for a day it did not ask about. */
  date: checkinDateSchema,
  checkin: checkinAnswersSchema.nullable(),
  /** Kilograms as a number; null when nothing was weighed that day. */
  bodyweightKg: z.number().nonnegative().nullable(),
});

export type CheckinAnswers = z.infer<typeof checkinAnswersSchema>;
export type CheckinRead = z.infer<typeof checkinReadSchema>;

/** The one spelling of the read's URL, so the key and the path cannot drift. */
export function checkinReadPath(date: string): string {
  return `/api/checkins/${encodeURIComponent(date)}`;
}
