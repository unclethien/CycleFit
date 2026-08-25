import { relations } from "drizzle-orm";
import {
  bigint,
  boolean,
  index,
  pgEnum,
  pgTable,
  text,
  uuid,
} from "drizzle-orm/pg-core";

import { bytea, createdAt, primaryKeyId, timestampTz } from "./columns.ts";

/**
 * Identity & auth (DATA_MODEL.md "Domain: identity & auth (M0)").
 *
 * Single-user-first, but multi-user in shape: every downstream table carries a
 * `user_id` FK, so adding a second user is a data change and not a migration.
 */

export const authChallengeKind = pgEnum("auth_challenge_kind", [
  "registration",
  "authentication",
]);

export const users = pgTable("users", {
  id: primaryKeyId(),
  displayName: text("display_name").notNull(),
  isAdmin: boolean("is_admin").notNull().default(false),
  createdAt: createdAt(),
});

export const userCredentials = pgTable(
  "user_credentials",
  {
    id: primaryKeyId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** base64url-encoded WebAuthn credential id. */
    credentialId: text("credential_id").notNull().unique(),
    publicKey: bytea("public_key").notNull(),
    /**
     * WebAuthn signature counter. bigint because the spec allows a full uint32
     * and some authenticators increment aggressively; read back as a JS number
     * since the value stays far below Number.MAX_SAFE_INTEGER.
     */
    counter: bigint("counter", { mode: "number" }).notNull().default(0),
    transports: text("transports").array(),
    /** User-facing name, e.g. "iPhone 16 Pro". */
    label: text("label"),
    deviceType: text("device_type"),
    backedUp: boolean("backed_up").notNull().default(false),
    createdAt: createdAt(),
    lastUsedAt: timestampTz("last_used_at"),
  },
  (table) => [index("user_credentials_user_id_idx").on(table.userId)],
);

export const authChallenges = pgTable(
  "auth_challenges",
  {
    id: primaryKeyId(),
    /** Null during first-user registration, when no user row exists yet. */
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    challenge: text("challenge").notNull(),
    kind: authChallengeKind("kind").notNull(),
    expiresAt: timestampTz("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("auth_challenges_user_id_idx").on(table.userId),
    // Drives the expiry sweep, which scans by deadline and nothing else.
    index("auth_challenges_expires_at_idx").on(table.expiresAt),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    id: primaryKeyId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /**
     * SHA-256 of the opaque cookie token. The token itself never reaches the
     * database, so a database leak cannot be replayed as a live session.
     */
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestampTz("expires_at").notNull(),
    createdAt: createdAt(),
    lastSeenAt: timestampTz("last_seen_at"),
  },
  (table) => [
    index("sessions_user_id_idx").on(table.userId),
    index("sessions_expires_at_idx").on(table.expiresAt),
  ],
);

/**
 * Invite-only registration after the first user (validation decision
 * 2026-08-24). The first user bootstraps freely; everyone after needs a valid
 * unexpired token from an admin-generated link.
 */
export const userInvites = pgTable(
  "user_invites",
  {
    id: primaryKeyId(),
    /** SHA-256 of the invite token, for the same reason as `sessions`. */
    tokenHash: text("token_hash").notNull().unique(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label"),
    expiresAt: timestampTz("expires_at").notNull(),
    usedBy: uuid("used_by").references(() => users.id, { onDelete: "set null" }),
    usedAt: timestampTz("used_at"),
    createdAt: createdAt(),
  },
  (table) => [index("user_invites_created_by_idx").on(table.createdBy)],
);

export const usersRelations = relations(users, ({ many }) => ({
  credentials: many(userCredentials),
  sessions: many(sessions),
}));

export const userCredentialsRelations = relations(userCredentials, ({ one }) => ({
  user: one(users, { fields: [userCredentials.userId], references: [users.id] }),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, { fields: [sessions.userId], references: [users.id] }),
}));
