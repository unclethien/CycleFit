import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

import { db, type TransactionRunner } from "@/server/db/client";
import type { Onboarding } from "@/lib/onboarding/profile";
import {
  equipment,
  movementPatterns,
  movementRestrictions,
  userEquipment,
  userProfiles,
} from "@/server/db/schema";

/**
 * Profile reads (DATA_MODEL.md "Domain: profile & preferences").
 *
 * The row is created at registration with defaults, so it normally exists; the
 * callers still treat it as optional rather than assuming, because a missing
 * profile should degrade to a default rather than fail a request.
 */

export type ProfileSnapshotSettings = {
  /** The zone the user's calendar days are measured in. */
  timezone: string;
  unitSystem: (typeof userProfiles.unitSystem.enumValues)[number];
  effortScale: (typeof userProfiles.effortScale.enumValues)[number];
  wakeLockEnabled: boolean;
  restTimerDefaultSeconds: number;
};

/**
 * The settings the offline snapshot carries (OFFLINE_SYNC.md §2).
 *
 * One read rather than three, because the snapshot is assembled in a single
 * pass and these are wanted at the same instant: the zone decides which day
 * "today" is, the unit and effort scale decide how the logger renders a set to
 * someone with no network, and the timer settings decide how long it rests
 * them and whether it holds the screen awake while it does.
 */
export async function findProfileSnapshotSettings(
  userId: string,
): Promise<ProfileSnapshotSettings | undefined> {
  const [row] = await db
    .select({
      timezone: userProfiles.timezone,
      unitSystem: userProfiles.unitSystem,
      effortScale: userProfiles.effortScale,
      wakeLockEnabled: userProfiles.wakeLockEnabled,
      restTimerDefaultSeconds: userProfiles.restTimerDefaultSeconds,
    })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);

  return row;
}

/**
 * What `/today` needs before it can render anything: whether onboarding has
 * happened, and which units to show.
 *
 * Separate from `findOnboardingState` because `/today` asks on every cold start
 * and has no use for the catalogs — and separate from the session endpoint
 * because "who is signed in" and "is their profile set up" are different
 * questions, and joining the second onto the first would cost every page guard
 * a read it never looks at.
 */
export type OnboardingStatus = {
  onboardedAt: Date | null;
  unitSystem: (typeof userProfiles.unitSystem.enumValues)[number];
};

export async function findOnboardingStatus(
  userId: string,
): Promise<OnboardingStatus | undefined> {
  const [row] = await db
    .select({
      onboardedAt: userProfiles.onboardedAt,
      unitSystem: userProfiles.unitSystem,
    })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);

  return row;
}

/**
 * Everything onboarding needs to render and everything it wrote last time.
 *
 * Returned as one read because the form is a single submit: fetching the
 * profile, the equipment selection and the restrictions separately would let a
 * concurrent save show the caller a half-updated picture, and the form would
 * then submit it back as the new truth.
 */
export type OnboardingState = {
  onboardedAt: Date | null;
  unitSystem: (typeof userProfiles.unitSystem.enumValues)[number];
  effortScale: (typeof userProfiles.effortScale.enumValues)[number];
  noveltyPreference: (typeof userProfiles.noveltyPreference.enumValues)[number];
  primaryGoal: string | null;
  trainingExperience:
    (typeof userProfiles.trainingExperience.enumValues)[number] | null;
  availableDays: number[] | null;
  maxWorkoutMinutes: number | null;
  equipmentSlugs: string[];
  restrictions: { description: string; movementPatternSlug: string | null }[];
};

export async function findOnboardingState(
  userId: string,
): Promise<OnboardingState | undefined> {
  const [profile] = await db
    .select({
      onboardedAt: userProfiles.onboardedAt,
      unitSystem: userProfiles.unitSystem,
      effortScale: userProfiles.effortScale,
      noveltyPreference: userProfiles.noveltyPreference,
      primaryGoal: userProfiles.primaryGoal,
      trainingExperience: userProfiles.trainingExperience,
      availableDays: userProfiles.availableDays,
      maxWorkoutMinutes: userProfiles.maxWorkoutMinutes,
    })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);

  if (!profile) return undefined;

  const [equipmentRows, restrictionRows] = await Promise.all([
    db
      .select({ slug: equipment.slug })
      .from(userEquipment)
      .innerJoin(equipment, eq(equipment.id, userEquipment.equipmentId))
      .where(eq(userEquipment.userId, userId))
      .orderBy(equipment.slug),
    db
      .select({
        description: movementRestrictions.description,
        movementPatternSlug: movementPatterns.slug,
      })
      .from(movementRestrictions)
      .leftJoin(
        movementPatterns,
        eq(movementPatterns.id, movementRestrictions.movementPatternId),
      )
      .where(
        and(
          eq(movementRestrictions.userId, userId),
          eq(movementRestrictions.active, true),
        ),
      )
      .orderBy(movementRestrictions.createdAt, movementRestrictions.id),
  ]);

  return {
    ...profile,
    equipmentSlugs: equipmentRows.map((row) => row.slug),
    restrictions: restrictionRows,
  };
}

/** A slug the user picked that no catalog row answers to. */
export class UnknownSlugError extends Error {
  constructor(
    readonly kind: "equipment" | "movementPattern",
    readonly slugs: string[],
  ) {
    super(`Unknown ${kind} slug(s): ${slugs.join(", ")}`);
    this.name = "UnknownSlugError";
  }
}

/**
 * Persist onboarding.
 *
 * One transaction, because the three writes are one answer to one question. A
 * profile updated without its equipment describes a user who trains with
 * whatever the last submission happened to leave behind, and the plan-validation
 * gate reads exactly that column to decide which exercises are reachable.
 *
 * Equipment is replaced as a set rather than merged: the form presents every
 * catalog row with a checkbox, so an unchecked box is a positive statement that
 * the user does not have it, and merging would make removing anything
 * impossible. `movement_restrictions` is deactivated rather than deleted — the
 * table's `active` flag exists so a resolved restriction survives as the reason
 * it once existed.
 */
export async function saveOnboarding(
  userId: string,
  input: Onboarding,
): Promise<{ onboardedAt: Date }> {
  const onboardedAt = new Date();

  await db.transaction(async (tx) => {
    const equipmentIds = await resolveSlugs(
      tx,
      "equipment",
      equipment.id,
      equipment.slug,
      input.equipmentSlugs,
    );

    const patternSlugs = [
      ...new Set(
        input.restrictions
          .map((restriction) => restriction.movementPatternSlug)
          .filter((slug): slug is string => slug !== undefined),
      ),
    ];

    const patternIds = await resolveSlugs(
      tx,
      "movementPattern",
      movementPatterns.id,
      movementPatterns.slug,
      patternSlugs,
    );

    await tx
      .update(userProfiles)
      .set({
        unitSystem: input.unitSystem,
        effortScale: input.effortScale,
        noveltyPreference: input.noveltyPreference,
        primaryGoal: input.primaryGoal,
        trainingExperience: input.trainingExperience,
        availableDays: input.availableDays,
        maxWorkoutMinutes: input.maxWorkoutMinutes,
        onboardedAt,
        // Set explicitly rather than by `$onUpdate`, matching the rest of the
        // repository layer, so the stamp does not depend on Drizzle's hook
        // firing for this particular call shape.
        updatedAt: onboardedAt,
      })
      .where(eq(userProfiles.userId, userId));

    await tx.delete(userEquipment).where(eq(userEquipment.userId, userId));

    if (equipmentIds.size > 0) {
      await tx
        .insert(userEquipment)
        .values([...equipmentIds.values()].map((id) => ({ userId, equipmentId: id })));
    }

    await tx
      .update(movementRestrictions)
      .set({ active: false })
      .where(
        and(
          eq(movementRestrictions.userId, userId),
          eq(movementRestrictions.active, true),
        ),
      );

    if (input.restrictions.length > 0) {
      await tx.insert(movementRestrictions).values(
        input.restrictions.map((restriction) => ({
          userId,
          description: restriction.description,
          movementPatternId:
            restriction.movementPatternSlug === undefined
              ? null
              : (patternIds.get(restriction.movementPatternSlug) ?? null),
        })),
      );
    }
  });

  return { onboardedAt };
}

/**
 * Slugs to ids, refusing the whole submission if any is unknown.
 *
 * Silently dropping an unrecognised slug would record a narrower equipment set
 * than the user selected, and the difference only surfaces much later as an
 * exercise the planner refused to schedule.
 */
async function resolveSlugs(
  tx: TransactionRunner,
  kind: "equipment" | "movementPattern",
  idColumn: PgColumn,
  slugColumn: PgColumn,
  slugs: string[],
): Promise<Map<string, string>> {
  if (slugs.length === 0) return new Map();

  const rows = await tx
    .select({ id: idColumn, slug: slugColumn })
    .from(idColumn.table)
    .where(inArray(slugColumn, slugs));

  const found = new Map<string, string>(
    rows.map((row) => [row.slug as string, row.id as string]),
  );

  const missing = slugs.filter((slug) => !found.has(slug));
  if (missing.length > 0) throw new UnknownSlugError(kind, missing);

  return found;
}
