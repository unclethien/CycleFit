import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

import type { BodyweightLog, PlannerProfileColumns } from "@/domain/planning/contract";
import type { RestPreference } from "@/domain/planning/rest-preference";
import { db, type TransactionRunner } from "@/server/db/client";
import type { Onboarding } from "@/lib/onboarding/profile";
import type { Preferences } from "@/lib/settings/preferences";
import { withCoachDefaults, type CoachPreferences } from "@/lib/coach/preferences";
import { scheduleIssue } from "@/lib/onboarding/training-schedule";
import {
  bodyweightEntries,
  equipment,
  movementPatterns,
  movementRestrictions,
  userEquipment,
  userProfiles,
} from "@/server/db/schema";
import { localDate, resolveTimeZone } from "@/server/time/zone";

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
  tx: TransactionRunner = db,
): Promise<ProfileSnapshotSettings | undefined> {
  const [row] = await tx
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
  /** What the user calls the coach; every screen that offers it needs the name. */
  coachName: string;
  /** Which calendar day it is for them, for screens that judge dates. */
  timezone: string;
};

export async function findOnboardingStatus(
  userId: string,
): Promise<OnboardingStatus | undefined> {
  const [row] = await db
    .select({
      onboardedAt: userProfiles.onboardedAt,
      unitSystem: userProfiles.unitSystem,
      coachName: userProfiles.coachName,
      timezone: userProfiles.timezone,
    })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);

  return row;
}

/**
 * What the planner is allowed to know about a user.
 *
 * Assembled from named columns rather than by selecting the row, because this
 * object is what reaches a third-party model (docs/AI_SAFETY.md "Privacy"):
 * `select()` would quietly widen the prompt every time a column is added to
 * `user_profiles`. `toPlannerProfile` then rebuilds it field by field, and a
 * unit test holds the result against the allowlist.
 *
 * `timezone` and `onboardedAt` come along because the caller needs them and the
 * read is already here — the zone decides which day the cycle starts on, and
 * the stamp decides whether there is anything to plan from. Neither is part of
 * the profile handed to the model.
 */
export type PlannerProfileRead = PlannerProfileColumns & {
  timezone: string;
  onboardedAt: Date | null;
};

export async function findPlannerProfile(
  userId: string,
  tx: TransactionRunner = db,
): Promise<PlannerProfileRead | undefined> {
  const [row] = await tx
    .select({
      timezone: userProfiles.timezone,
      onboardedAt: userProfiles.onboardedAt,
      goal: userProfiles.primaryGoal,
      experience: userProfiles.trainingExperience,
      availableDays: userProfiles.availableDays,
      workoutsPerWeek: userProfiles.workoutsPerWeek,
      maxWorkoutMinutes: userProfiles.maxWorkoutMinutes,
      effortScale: userProfiles.effortScale,
      noveltyPreference: userProfiles.noveltyPreference,
      unitSystem: userProfiles.unitSystem,
      heightCm: userProfiles.heightCm,
      includeCardio: userProfiles.includeCardio,
      restPreference: userProfiles.restPreference,
    })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);

  return row;
}

/**
 * The user's recent weigh-ins, newest first, for the planner's view of their
 * trajectory.
 *
 * Newest measured day first and, within a day, the newest row — the same order
 * the latest-weigh-in read uses, so a corrected reading wins. The unique
 * `(user_id, measured_on)` index means the rows returned are distinct days,
 * and the limit is therefore a number of weigh-ins and a number of days at
 * once.
 *
 * Takes a transaction runner, unlike `findLatestBodyweight`: the planning
 * context assembles itself inside the caller's transaction and must see the
 * same instant as the profile read beside it.
 */
export async function findRecentBodyweights(
  userId: string,
  tx: TransactionRunner = db,
  limit = 7,
): Promise<BodyweightLog[]> {
  const rows = await tx
    .select({
      measuredOn: bodyweightEntries.measuredOn,
      weightKg: bodyweightEntries.weightKg,
    })
    .from(bodyweightEntries)
    .where(eq(bodyweightEntries.userId, userId))
    .orderBy(desc(bodyweightEntries.measuredOn), desc(bodyweightEntries.createdAt))
    .limit(limit);

  // `numeric` arrives as a string. One decimal is what a scale reads and what
  // the check-in form accepts; two would only make the prompt look precise.
  return rows.map((row) => ({
    measuredOn: row.measuredOn,
    weightKg: Math.round(Number(row.weightKg) * 10) / 10,
  }));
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
  heightCm: number | null;
  /**
   * The user's latest weigh-in and the day it was taken, so a form can seed the
   * weight field only when that day is today — a returning user saving a
   * schedule change must not re-stamp today with a month-old reading.
   */
  bodyweightKg: number | null;
  bodyweightMeasuredOn: string | null;
  effortScale: (typeof userProfiles.effortScale.enumValues)[number];
  noveltyPreference: (typeof userProfiles.noveltyPreference.enumValues)[number];
  primaryGoal: string | null;
  trainingExperience:
    (typeof userProfiles.trainingExperience.enumValues)[number] | null;
  availableDays: number[] | null;
  workoutsPerWeek?: number | null;
  maxWorkoutMinutes: number | null;
  includeCardio: boolean;
  restPreference: RestPreference;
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
      heightCm: userProfiles.heightCm,
      includeCardio: userProfiles.includeCardio,
      restPreference: userProfiles.restPreference,
      effortScale: userProfiles.effortScale,
      noveltyPreference: userProfiles.noveltyPreference,
      primaryGoal: userProfiles.primaryGoal,
      trainingExperience: userProfiles.trainingExperience,
      availableDays: userProfiles.availableDays,
      workoutsPerWeek: userProfiles.workoutsPerWeek,
      maxWorkoutMinutes: userProfiles.maxWorkoutMinutes,
    })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);

  if (!profile) return undefined;

  const [equipmentSlugs, restrictionRows, bodyweight] = await Promise.all([
    listUserEquipmentSlugs(userId),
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
    findLatestBodyweight(userId),
  ]);

  return {
    ...profile,
    bodyweightKg: bodyweight === undefined ? null : Number(bodyweight.weightKg),
    bodyweightMeasuredOn: bodyweight?.measuredOn ?? null,
    equipmentSlugs,
    restrictions: restrictionRows,
  };
}

/**
 * The newest weigh-in, read the way the snapshot reads it: newest measured day,
 * and within a day the newest row, so a corrected reading wins.
 */
async function findLatestBodyweight(
  userId: string,
): Promise<{ weightKg: string; measuredOn: string } | undefined> {
  const [row] = await db
    .select({
      weightKg: bodyweightEntries.weightKg,
      measuredOn: bodyweightEntries.measuredOn,
    })
    .from(bodyweightEntries)
    .where(eq(bodyweightEntries.userId, userId))
    .orderBy(desc(bodyweightEntries.measuredOn), desc(bodyweightEntries.createdAt))
    .limit(1);

  return row;
}

/** The user's equipment as sorted slugs — the shape both screens render and submit. */
async function listUserEquipmentSlugs(userId: string): Promise<string[]> {
  const rows = await db
    .select({ slug: equipment.slug })
    .from(userEquipment)
    .innerJoin(equipment, eq(equipment.id, userEquipment.equipmentId))
    .where(eq(userEquipment.userId, userId))
    .orderBy(equipment.slug);

  return rows.map((row) => row.slug);
}

/**
 * What the settings screen edits: the logger's preferences and the equipment
 * set. The same columns the offline snapshot's `preferences` key is assembled
 * from, so what Settings shows is what the logger will render after its next
 * snapshot read.
 */
export async function findPreferences(
  userId: string,
): Promise<(Preferences & CoachPreferences) | undefined> {
  const [profile] = await db
    .select({
      unitSystem: userProfiles.unitSystem,
      effortScale: userProfiles.effortScale,
      restTimerDefaultSeconds: userProfiles.restTimerDefaultSeconds,
      wakeLockEnabled: userProfiles.wakeLockEnabled,
      theme: userProfiles.theme,
      accent: userProfiles.accent,
      coachName: userProfiles.coachName,
      coachPersonality: userProfiles.coachPersonality,
      coachResponseLength: userProfiles.coachResponseLength,
      availableDays: userProfiles.availableDays,
      workoutsPerWeek: userProfiles.workoutsPerWeek,
      primaryGoal: userProfiles.primaryGoal,
      trainingExperience: userProfiles.trainingExperience,
      timezone: userProfiles.timezone,
      heightCm: userProfiles.heightCm,
    })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);

  if (!profile) return undefined;

  const { primaryGoal, trainingExperience, heightCm, ...columns } = profile;

  return {
    ...columns,
    ...withCoachDefaults(profile),
    // Absent rather than null: the schema's optional fields mean "preserve",
    // and a profile that never answered these has nothing to seed the form
    // with. The zone is `not null`, so it always comes through.
    ...(primaryGoal === null ? {} : { primaryGoal }),
    ...(trainingExperience === null ? {} : { trainingExperience }),
    ...(heightCm === null ? {} : { heightCm }),
    equipmentSlugs: await listUserEquipmentSlugs(userId),
  };
}

/**
 * Persist the settings screen.
 *
 * One transaction for the reason onboarding uses one: the columns and the
 * equipment set are one answer. Preserves the onboarded stamp, goal and
 * restrictions. Schedule preferences affect future drafts only; changing a
 * preference later must never read as "this user never onboarded".
 */
export async function savePreferences(
  userId: string,
  input: Preferences,
): Promise<Preferences & CoachPreferences> {
  return db.transaction(async (tx) => {
    const merged = await mergedProfilePreferences(tx, userId, input);
    await tx
      .update(userProfiles)
      .set({
        unitSystem: input.unitSystem,
        // Set only when an older client sends it; no screen asks for it now.
        ...(input.effortScale === undefined ? {} : { effortScale: input.effortScale }),
        restTimerDefaultSeconds: input.restTimerDefaultSeconds,
        wakeLockEnabled: input.wakeLockEnabled,
        theme: input.theme,
        accent: input.accent,
        // Set only when sent. These three arrived after older clients shipped,
        // and the whole PUT is a replacement — writing `undefined` through as a
        // value would blank a goal or a zone the caller never meant to touch.
        ...(input.primaryGoal === undefined ? {} : { primaryGoal: input.primaryGoal }),
        ...(input.trainingExperience === undefined
          ? {}
          : { trainingExperience: input.trainingExperience }),
        ...(input.timezone === undefined ? {} : { timezone: input.timezone }),
        ...(input.heightCm === undefined ? {} : { heightCm: input.heightCm }),
        ...merged,
        updatedAt: new Date(),
      })
      .where(eq(userProfiles.userId, userId));

    await replaceUserEquipment(tx, userId, input.equipmentSlugs);
    return { ...input, ...merged };
  });
}

export class InvalidScheduleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidScheduleError";
  }
}

/** Serialize both writers so old clients cannot erase or invalidate new preferences. */
async function mergedProfilePreferences(
  tx: TransactionRunner,
  userId: string,
  input: {
    coachName?: string | undefined;
    coachPersonality?: CoachPreferences["coachPersonality"] | undefined;
    coachResponseLength?: CoachPreferences["coachResponseLength"] | undefined;
    availableDays?: number[] | null | undefined;
    workoutsPerWeek?: number | null | undefined;
  },
): Promise<
  CoachPreferences & { availableDays: number[] | null; workoutsPerWeek: number | null }
> {
  const [stored] = await tx
    .select({
      availableDays: userProfiles.availableDays,
      workoutsPerWeek: userProfiles.workoutsPerWeek,
      coachName: userProfiles.coachName,
      coachPersonality: userProfiles.coachPersonality,
      coachResponseLength: userProfiles.coachResponseLength,
    })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .for("update");
  const schedule = {
    availableDays:
      input.availableDays === undefined
        ? (stored?.availableDays ?? null)
        : input.availableDays,
    workoutsPerWeek:
      input.workoutsPerWeek === undefined
        ? (stored?.workoutsPerWeek ?? null)
        : input.workoutsPerWeek,
  };
  const issue = scheduleIssue(schedule);
  if (issue) throw new InvalidScheduleError(issue);
  return {
    ...schedule,
    ...withCoachDefaults({
      coachName: input.coachName ?? stored?.coachName,
      coachPersonality: input.coachPersonality ?? stored?.coachPersonality,
      coachResponseLength: input.coachResponseLength ?? stored?.coachResponseLength,
    }),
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
    const merged = await mergedProfilePreferences(tx, userId, input);
    // Equipment first, as it has always been: when a submission carries both an
    // unknown equipment slug and an unknown movement-pattern slug, the error
    // names the equipment slug. Order inside the transaction changes nothing
    // else — every write here commits or rolls back together.
    await replaceUserEquipment(tx, userId, input.equipmentSlugs);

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

    const [profile] = await tx
      .update(userProfiles)
      .set({
        unitSystem: input.unitSystem,
        ...(input.effortScale === undefined ? {} : { effortScale: input.effortScale }),
        noveltyPreference: input.noveltyPreference,
        primaryGoal: input.primaryGoal,
        trainingExperience: input.trainingExperience,
        // The device's zone when the form sent one; otherwise the
        // `DEFAULT_TIMEZONE` registration wrote stays as it is.
        ...(input.timezone === undefined ? {} : { timezone: input.timezone }),
        // Absent means preserve, the same rule the zone above follows: a client
        // that does not ask for a height must not blank the stored one.
        ...(input.heightCm === undefined ? {} : { heightCm: input.heightCm }),
        ...merged,
        maxWorkoutMinutes: input.maxWorkoutMinutes,
        ...(input.includeCardio === undefined
          ? {}
          : { includeCardio: input.includeCardio }),
        // Absent means preserve, like the cardio toggle: a client that predates
        // the choice must not reset it to the standard rest.
        ...(input.restPreference === undefined
          ? {}
          : { restPreference: input.restPreference }),
        onboardedAt,
        // Set explicitly rather than by `$onUpdate`, matching the rest of the
        // repository layer, so the stamp does not depend on Drizzle's hook
        // firing for this particular call shape.
        updatedAt: onboardedAt,
      })
      .where(eq(userProfiles.userId, userId))
      // Read back rather than added to `mergedProfilePreferences`' locked
      // select: that result is spread into the `set` above, so an extra key
      // there would be an extra column write.
      .returning({ timezone: userProfiles.timezone });

    /**
     * The submitted weight becomes the user's weigh-in for today, in the same
     * transaction as the profile: a height with no weight beside it, or the
     * reverse, must not be reachable.
     *
     * The day is the profile's own, taken from the zone this transaction has
     * just written — the submitted one when the form sent it, the stored one
     * otherwise — so a user in Kiritimati and a user in Niue submitting at the
     * same instant are recorded on their own dates. Upserted on
     * `(user_id, measured_on)` exactly as the check-in applier does, which is
     * what makes re-submitting onboarding idempotent rather than additive.
     */
    if (input.bodyweightKg !== undefined) {
      const weightKg = input.bodyweightKg.toFixed(2);
      await tx
        .insert(bodyweightEntries)
        .values({
          userId,
          measuredOn: localDate(onboardedAt, resolveTimeZone(profile?.timezone)),
          weightKg,
        })
        .onConflictDoUpdate({
          target: [bodyweightEntries.userId, bodyweightEntries.measuredOn],
          set: { weightKg },
        });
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
 * Replace the user's equipment as a set.
 *
 * Shared by onboarding and settings so the two writers cannot drift. Replaced
 * rather than merged: both screens present every catalog row as a chip, so an
 * unticked chip is a positive statement that the user does not have it, and
 * merging would make removing anything impossible. An unknown slug refuses the
 * whole write (`resolveSlugs`), inside the caller's transaction.
 */
async function replaceUserEquipment(
  tx: TransactionRunner,
  userId: string,
  slugs: string[],
): Promise<void> {
  const equipmentIds = await resolveSlugs(
    tx,
    "equipment",
    equipment.id,
    equipment.slug,
    slugs,
  );

  await tx.delete(userEquipment).where(eq(userEquipment.userId, userId));

  if (equipmentIds.size > 0) {
    await tx
      .insert(userEquipment)
      .values([...equipmentIds.values()].map((id) => ({ userId, equipmentId: id })));
  }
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
