import "server-only";
import { and, eq, sql } from "drizzle-orm";

import { CYCLE_DAY_COUNT } from "@/lib/cycles/plan-input";
import { db } from "@/server/db/client";
import { isUniqueViolation } from "@/server/db/errors";
import { trainingCycles, workoutDays } from "@/server/db/schema";

/**
 * Making a cycle live.
 *
 * The one-active-cycle rule is a partial unique index on `training_cycles`
 * (`status = 'active'`), not an application check, because an application check
 * races under READ COMMITTED — two activations arriving together would both
 * read "no active cycle" and both write one. So the index is allowed to be the
 * arbiter and its violation is translated here, rather than being pre-empted by
 * a read that cannot be trusted.
 */

export type ActivationOutcome =
  | { ok: true; activatedAt: Date }
  | { ok: false; reason: "not_found" | "not_draft" | "incomplete" | "already_active" };

export async function activateCycle(
  userId: string,
  cycleId: string,
): Promise<ActivationOutcome> {
  const activatedAt = new Date();

  try {
    return await db.transaction(async (tx) => {
      const [cycle] = await tx
        .select({ status: trainingCycles.status })
        .from(trainingCycles)
        .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)))
        .limit(1);

      if (!cycle) return { ok: false, reason: "not_found" } as const;

      // Only a draft goes live. Re-activating a completed cycle would reopen
      // history that sessions are already logged against.
      if (cycle.status !== "draft") return { ok: false, reason: "not_draft" } as const;

      const [dayCount] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(workoutDays)
        .where(eq(workoutDays.cycleId, cycleId));

      // A short cycle would activate and then leave /today with nothing to
      // schedule on the days it is missing.
      if (dayCount?.count !== CYCLE_DAY_COUNT) {
        return { ok: false, reason: "incomplete" } as const;
      }

      await tx
        .update(trainingCycles)
        .set({ status: "active", approvedAt: activatedAt })
        .where(eq(trainingCycles.id, cycleId));

      return { ok: true, activatedAt } as const;
    });
  } catch (error) {
    // The index fired: this user already has a live cycle. A conflict, not a
    // fault — the caller has to finish or archive the current one first.
    if (isUniqueViolation(error)) {
      return { ok: false, reason: "already_active" };
    }
    throw error;
  }
}
