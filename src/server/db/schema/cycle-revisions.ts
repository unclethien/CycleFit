import { sql } from "drizzle-orm";
import { check, integer, jsonb, pgTable, primaryKey, uuid } from "drizzle-orm/pg-core";
import { createdAt } from "./columns.ts";
import {
  trainingCycles,
  type workoutDays,
  type exerciseGroups,
  type plannedExercises,
} from "./workouts.ts";

/** Full historical tree: row identities and numeric precision survive draft replacement. */
export type CycleRevisionSnapshot = {
  version: 1;
  /** Older snapshots lack this evidence and cannot authorize historical recovery. */
  exerciseMetadata?: Array<{
    id: string;
    name: string;
    slug: string;
    modality: string;
    laterality: string | null;
  }>;
  cycle: Omit<typeof trainingCycles.$inferSelect, "createdAt" | "approvedAt"> & {
    createdAt: string;
    approvedAt: string | null;
  };
  days: Array<typeof workoutDays.$inferSelect & { plannedFor: string }>;
  groups: Array<typeof exerciseGroups.$inferSelect>;
  plannedExercises: Array<typeof plannedExercises.$inferSelect>;
};

export const cycleRevisions = pgTable(
  "cycle_revisions",
  {
    cycleId: uuid("cycle_id")
      .notNull()
      .references(() => trainingCycles.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    snapshot: jsonb("snapshot").$type<CycleRevisionSnapshot>().notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.cycleId, table.revision] }),
    check("cycle_revisions_revision_nonnegative", sql`${table.revision} >= 0`),
  ],
);
