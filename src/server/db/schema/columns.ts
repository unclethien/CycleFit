import { customType, timestamp, uuid } from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

/**
 * Shared column builders (DATA_MODEL.md "Conventions").
 *
 * Kept in one place so every table agrees on PK generation and timestamp
 * semantics — the schema spans seven phases and drift here would be invisible
 * until a migration failed.
 */

/**
 * Postgres `bytea`. Drizzle has no built-in bytea type; node-postgres already
 * hands back a Buffer for this column type, so the driver side is a pass-through.
 */
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

/**
 * Primary key: UUIDv7, time-sortable (DATA_MODEL.md "Conventions").
 *
 * Generated app-side rather than by Postgres because entities born offline
 * (`workout_sessions`, `set_logs`, operations — Phase 3) must mint their own id
 * on a phone with no database connection. Server-born rows use the same
 * generator so ids sort consistently across the whole dataset.
 */
export const primaryKeyId = () =>
  uuid("id")
    .primaryKey()
    .$defaultFn(() => uuidv7());

/** `created_at timestamptz not null default now()`. */
export const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/** `updated_at` on mutable rows; bumped by the app, not a trigger. */
export const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** Nullable point-in-time column (`last_used_at`, `expires_at`, …). */
export const timestampTz = (name: string) =>
  timestamp(name, { withTimezone: true });
