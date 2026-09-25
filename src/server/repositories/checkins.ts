import "server-only";
import { and, eq } from "drizzle-orm";

import type { CheckinRead } from "@/lib/checkins/contract";
import { db } from "@/server/db/client";
import { bodyweightEntries, dailyCheckins } from "@/server/db/schema";

/**
 * One owner's check-in and weigh-in for one calendar date.
 *
 * Both reads name the owner AND the date, and both land on the tables' own
 * `(user, date)` unique keys, so this is two index probes and can return
 * nothing but the one day asked about. Another owner's rows for the same date
 * are simply not matched: the answer is the empty day, byte for byte the same
 * as a day with nothing recorded, so the response cannot be used to learn that
 * somebody else checked in.
 *
 * One read-only repeatable-read transaction, because `upsertCheckin` writes the
 * two rows in one transaction and a reader between two statements could
 * otherwise see the new weight beside the old answers — a pairing that never
 * existed.
 *
 * The date is taken as stored: the check-in's own local calendar day, never
 * reinterpreted through a timezone here.
 */
export async function readCheckinForDate(
  userId: string,
  date: string,
): Promise<CheckinRead> {
  return db.transaction(
    async (tx) => {
      const [checkin] = await tx
        .select({
          energy: dailyCheckins.energy,
          soreness: dailyCheckins.soreness,
          sleepQuality: dailyCheckins.sleepQuality,
          notes: dailyCheckins.notes,
        })
        .from(dailyCheckins)
        .where(and(eq(dailyCheckins.userId, userId), eq(dailyCheckins.date, date)))
        .limit(1);

      const [weight] = await tx
        .select({ weightKg: bodyweightEntries.weightKg })
        .from(bodyweightEntries)
        .where(
          and(
            eq(bodyweightEntries.userId, userId),
            eq(bodyweightEntries.measuredOn, date),
          ),
        )
        .limit(1);

      return {
        date,
        checkin: checkin ?? null,
        // `numeric(5,2)` arrives as a string; the wire carries a number so no
        // client has to parse one.
        bodyweightKg: weight ? Number(weight.weightKg) : null,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
