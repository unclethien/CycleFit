import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  integer,
  pgEnum,
  pgTable,
  text,
  uuid,
} from "drizzle-orm/pg-core";

import {
  DEFAULT_REST_PREFERENCE,
  REST_PREFERENCES,
} from "../../../domain/planning/rest-preference.ts";
import { ACCENTS, THEMES } from "../../../lib/settings/appearance.ts";
import { MAX_HEIGHT_CM, MIN_HEIGHT_CM } from "../../../lib/workouts/height-units.ts";
import {
  COACH_PERSONALITIES,
  COACH_RESPONSE_LENGTHS,
  DEFAULT_COACH_PREFERENCES,
} from "../../../lib/coach/preferences.ts";
import { timestampTz, updatedAt } from "./columns.ts";
import { users } from "./auth.ts";

/**
 * Profile & preferences (DATA_MODEL.md "Domain: profile & preferences (M0/M2)").
 *
 * The row is created at registration with defaults and filled in by onboarding
 * (Phase 3), so every column past the PK is nullable or defaulted.
 */

export const unitSystem = pgEnum("unit_system", ["imperial", "metric"]);

export const trainingExperience = pgEnum("training_experience", [
  "beginner",
  "intermediate",
  "advanced",
]);

export const noveltyPreference = pgEnum("novelty_preference", [
  "consistent",
  "balanced",
  "fresh",
  "experimental",
]);

export const effortScale = pgEnum("effort_scale", ["rir", "rpe"]);

/** `'a', 'b'` — a tuple as SQL would list it inside `in (...)`. */
const sqlList = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(", "));

export const userProfiles = pgTable(
  "user_profiles",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    timezone: text("timezone").notNull().default("America/Chicago"),
    unitSystem: unitSystem("unit_system").notNull().default("imperial"),
    /**
     * Nullable, and it stays nullable: every profile that existed before the
     * question has no height, and none of them is sent back through
     * onboarding to answer it. Bounded by a check constraint reading the
     * same two constants the form and the schema do.
     */
    heightCm: integer("height_cm"),
    primaryGoal: text("primary_goal"),
    trainingExperience: trainingExperience("training_experience"),
    /** Day-of-week integers, 0 = Sunday. */
    preferredDays: integer("preferred_days").array(),
    availableDays: integer("available_days").array(),
    workoutsPerWeek: integer("workouts_per_week"),
    maxWorkoutMinutes: integer("max_workout_minutes"),
    /**
     * Thirty minutes of cardio after the lifting on every training day, a
     * low-impact one on a dedicated leg day. Off until the user asks for it.
     */
    includeCardio: boolean("include_cardio").notNull().default(false),
    /**
     * How long the lifter rests between sets, as the rest new plans write. Text
     * with a check constraint, like the appearance columns: the presets are a
     * product decision that may grow, and a check is one migration to change.
     * Defaulted to the rest the app wrote before the choice existed, so nobody's
     * plan changes until they pick one.
     */
    restPreference: text("rest_preference", { enum: REST_PREFERENCES })
      .notNull()
      .default(DEFAULT_REST_PREFERENCE),
    recoveryPreference: text("recovery_preference"),
    noveltyPreference: noveltyPreference("novelty_preference")
      .notNull()
      .default("balanced"),
    effortScale: effortScale("effort_scale").notNull().default("rir"),
    /**
     * PWA.md §3: Wake Lock is a UX nicety, never a correctness mechanism — the
     * timers recompute from absolute timestamps regardless of this setting.
     */
    wakeLockEnabled: boolean("wake_lock_enabled").notNull().default(true),
    restTimerDefaultSeconds: integer("rest_timer_default_seconds")
      .notNull()
      .default(120),
    /**
     * Appearance (DESIGN_SYSTEM.md §1.2). Text with a check constraint rather than
     * a Postgres enum: the allowed accents are a design decision that may grow
     * or shrink with the CSS, and a check is one migration to change where an
     * enum value can never be dropped.
     */
    theme: text("theme", { enum: THEMES }).notNull().default("dark"),
    accent: text("accent", { enum: ACCENTS }).notNull().default("lime"),
    coachName: text("coach_name")
      .notNull()
      .default(DEFAULT_COACH_PREFERENCES.coachName),
    coachPersonality: text("coach_personality", { enum: COACH_PERSONALITIES })
      .notNull()
      .default(DEFAULT_COACH_PREFERENCES.coachPersonality),
    coachResponseLength: text("coach_response_length", { enum: COACH_RESPONSE_LENGTHS })
      .notNull()
      .default(DEFAULT_COACH_PREFERENCES.coachResponseLength),
    notes: text("notes"),
    /**
     * Stamped when onboarding is submitted. An explicit marker rather than a
     * derivation from the answers themselves: clearing a goal in settings later
     * must not read as "this user never onboarded" and send them back through it.
     */
    onboardedAt: timestampTz("onboarded_at"),
    updatedAt: updatedAt(),
  },
  (table) => [
    check(
      "user_profiles_workouts_per_week_check",
      sql`${table.workoutsPerWeek} is null or (${table.workoutsPerWeek} between 2 and 7 and ${table.availableDays} is not null and ${table.workoutsPerWeek} <= cardinality(${table.availableDays}))`,
    ),
    check(
      "user_profiles_height_cm_check",
      sql`${table.heightCm} is null or ${table.heightCm} between ${sql.raw(String(MIN_HEIGHT_CM))} and ${sql.raw(String(MAX_HEIGHT_CM))}`,
    ),
    check(
      "user_profiles_rest_preference_check",
      sql`${table.restPreference} in (${sqlList(REST_PREFERENCES)})`,
    ),
    check("user_profiles_theme_check", sql`${table.theme} in (${sqlList(THEMES)})`),
    check("user_profiles_accent_check", sql`${table.accent} in (${sqlList(ACCENTS)})`),
    check(
      "user_profiles_coach_name_check",
      sql`char_length(${table.coachName}) between 1 and 40 and ${table.coachName} = btrim(${table.coachName}) and ${table.coachName} !~ '[[:cntrl:]]'`,
    ),
    check(
      "user_profiles_coach_personality_check",
      sql`${table.coachPersonality} in (${sqlList(COACH_PERSONALITIES)})`,
    ),
    check(
      "user_profiles_coach_response_length_check",
      sql`${table.coachResponseLength} in (${sqlList(COACH_RESPONSE_LENGTHS)})`,
    ),
  ],
);
