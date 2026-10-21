import "server-only";
import { restrictedPatternSlugsOf } from "@/domain/planning/candidate-pool";
import { toPlannerProfile, type PlannerProfile } from "@/domain/planning/contract";
import type { GateContext } from "@/domain/planning/validate-first-cycle";
import { db, type TransactionRunner } from "@/server/db/client";
import {
  findPlanningCandidates,
  type PlanningCandidatePool,
} from "@/server/repositories/planning-candidates";
import {
  findPlannerProfile,
  findRecentBodyweights,
} from "@/server/repositories/profile";

/**
 * Who the user is and what they may be given, assembled once.
 *
 * Both ends of the safety chain need this: generation, to decide what a plan
 * may contain, and approval, to re-ask the same questions of the rows about to
 * go live. Two assemblies would be two chances for the gates to be handed
 * subtly different worlds, and the whole point of the re-check is that it is
 * the same check.
 */

export type PlanningContext = {
  profile: PlannerProfile;
  pool: PlanningCandidatePool;
  /** The user's zone, for turning "now" into the date a cycle starts on. */
  timeZone: string;
  /** Everything the gates read, less the start date, which the plan carries. */
  gates: Omit<GateContext, "startsOn">;
};

/**
 * Null means the user has not finished onboarding: no goal, no experience, no
 * days, no session length, or never marked done. Callers decide what that means
 * for them — generation cannot start, approval cannot re-check — but neither
 * can proceed on a profile with holes in it.
 */
export async function loadPlanningContext(
  userId: string,
  tx: TransactionRunner = db,
): Promise<PlanningContext | null> {
  const stored = await findPlannerProfile(userId, tx);
  const experience = stored?.experience;

  if (!stored || stored.onboardedAt === null || !experience) return null;

  // Two independent reads of the same transaction, one after the other because
  // a transaction has a single connection: what the user may be given, and what
  // their body has been doing lately.
  const pool = await findPlanningCandidates(userId, experience, tx);
  const bodyweightHistory = await findRecentBodyweights(userId, tx);
  const profile = toPlannerProfile(stored, pool.restrictions, bodyweightHistory);

  if (profile === null) return null;

  return {
    profile,
    pool,
    timeZone: stored.timezone,
    gates: {
      profile,
      candidatesById: new Map(
        pool.candidates.map((candidate) => [candidate.exerciseId, candidate]),
      ),
      userEquipmentSlugs: new Set(pool.equipmentSlugs),
      restrictedPatternSlugs: restrictedPatternSlugsOf(profile),
      restrictedExerciseIds: new Set(pool.restrictedExerciseIds),
    },
  };
}
