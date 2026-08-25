import { relations } from "drizzle-orm";
import { boolean, integer, pgEnum, pgTable, text, uuid } from "drizzle-orm/pg-core";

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

export const userProfiles = pgTable("user_profiles", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  timezone: text("timezone").notNull().default("America/Chicago"),
  unitSystem: unitSystem("unit_system").notNull().default("imperial"),
  primaryGoal: text("primary_goal"),
  trainingExperience: trainingExperience("training_experience"),
  /** Day-of-week integers, 0 = Sunday. */
  preferredDays: integer("preferred_days").array(),
  availableDays: integer("available_days").array(),
  maxWorkoutMinutes: integer("max_workout_minutes"),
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
  restTimerDefaultSeconds: integer("rest_timer_default_seconds").notNull().default(120),
  notes: text("notes"),
  /**
   * Stamped when onboarding is submitted. An explicit marker rather than a
   * derivation from the answers themselves: clearing a goal in settings later
   * must not read as "this user never onboarded" and send them back through it.
   */
  onboardedAt: timestampTz("onboarded_at"),
  updatedAt: updatedAt(),
});

export const userProfilesRelations = relations(userProfiles, ({ one }) => ({
  user: one(users, { fields: [userProfiles.userId], references: [users.id] }),
}));
