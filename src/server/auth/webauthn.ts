import "server-only";
import { randomBytes } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type {
  AuthenticationResponseJSON,
  AuthenticatorTransportFuture,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";

import { db } from "@/server/db/client";
import { isUniqueViolation } from "@/server/db/errors";
import {
  authChallenges,
  userCredentials,
  userProfiles,
  users,
} from "@/server/db/schema";
import { env } from "@/server/env";
import { consumeInvite } from "@/server/auth/invites";

/**
 * WebAuthn ceremonies (@simplewebauthn v13).
 *
 * v13 notes worth keeping visible, because stale snippets are everywhere:
 * `userID` is a Uint8Array (v10+), the credential type is `WebAuthnCredential`
 * (renamed from `AuthenticatorDevice` in v11), and `verifyRegistrationResponse`
 * returns the credential nested under `registrationInfo.credential`.
 */

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

/** Discoverable credentials, so login needs no username field at all. */
const AUTHENTICATOR_SELECTION = {
  residentKey: "required",
  userVerification: "required",
} as const;

async function storeChallenge(
  challenge: string,
  kind: "registration" | "authentication",
  userId?: string,
): Promise<void> {
  await db.insert(authChallenges).values({
    challenge,
    kind,
    ...(userId ? { userId } : {}),
    expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
  });
}

/**
 * Atomically consumes a challenge: deletes it and reports whether it existed,
 * was unexpired, and was minted for `boundUserId`. Delete-and-check rather than
 * read-then-delete so a replayed response cannot pass two concurrent
 * verifications.
 *
 * `boundUserId` is what makes the stored `user_id` load-bearing rather than
 * decorative. A challenge minted for a signed-in user adding a passkey carries
 * their id; one minted for a new account or a sign-in carries null. Matching on
 * it means a challenge cannot cross between those uses — on a shared browser,
 * an add-passkey ceremony started by one user cannot be completed against
 * whoever happens to hold the session when the response comes back, and an
 * add-passkey challenge cannot be redirected into bootstrapping a new account.
 *
 * Exported so that rule can be tested directly: it is not reachable through the
 * ceremonies, which need a real authenticator response to get this far.
 */
export async function consumeChallenge(
  challenge: string,
  kind: "registration" | "authentication",
  boundUserId: string | null,
): Promise<boolean> {
  const deleted = await db
    .delete(authChallenges)
    .where(
      and(
        eq(authChallenges.challenge, challenge),
        eq(authChallenges.kind, kind),
        gt(authChallenges.expiresAt, new Date()),
        boundUserId === null
          ? isNull(authChallenges.userId)
          : eq(authChallenges.userId, boundUserId),
      ),
    )
    .returning({ id: authChallenges.id });

  return deleted.length > 0;
}

/** Drops expired challenges (Phase 1 step 4: "challenge table w/ expiry sweep"). */
export async function sweepExpiredChallenges(): Promise<void> {
  await db.delete(authChallenges).where(lt(authChallenges.expiresAt, new Date()));
}

/**
 * Registration options.
 *
 * `userId` is present when an existing signed-in user adds another passkey; it
 * is absent for a brand-new account, whose row does not exist yet.
 */
export async function buildRegistrationOptions(params: {
  userName: string;
  userDisplayName: string;
  userId?: string;
}): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const existing = params.userId
    ? await db
        .select({
          credentialId: userCredentials.credentialId,
          transports: userCredentials.transports,
        })
        .from(userCredentials)
        .where(eq(userCredentials.userId, params.userId))
    : [];

  const options = await generateRegistrationOptions({
    rpName: env.PASSKEY_RP_NAME,
    rpID: env.PASSKEY_RP_ID,
    // v10+: Uint8Array, not a string. For a new account there is no row yet,
    // so a random handle stands in — it is opaque to the authenticator and the
    // credential is looked up by credential id, never by user handle.
    userID: new TextEncoder().encode(params.userId ?? crypto.randomUUID()),
    userName: params.userName,
    userDisplayName: params.userDisplayName,
    attestationType: "none",
    authenticatorSelection: AUTHENTICATOR_SELECTION,
    // Stops the OS from silently creating a duplicate passkey for this account.
    excludeCredentials: existing.map((credential) => ({
      id: credential.credentialId,
      transports: (credential.transports ?? []) as AuthenticatorTransportFuture[],
    })),
  });

  await storeChallenge(options.challenge, "registration", params.userId);
  return options;
}

export type RegistrationOutcome =
  { ok: true; userId: string; isFirstUser: boolean } | { ok: false; reason: string };

/**
 * Advisory-lock key serialising account creation. Arbitrary but fixed; it only
 * has to be distinct from any other advisory lock this app takes.
 */
const REGISTRATION_LOCK_KEY = 8_471_023;

/**
 * Verifies a registration response and creates the account.
 *
 * User, profile, credential, and invite consumption go in one transaction: a
 * half-created account that owns no passkey would be unreachable and
 * un-deletable through the UI.
 *
 * Whether this is the first user is decided INSIDE the transaction, under an
 * advisory lock, rather than trusted from the caller. The caller's check is
 * necessarily stale by the time it gets here, and on a publicly-reachable
 * origin two registrations racing during the setup window would otherwise both
 * observe an empty users table and both self-grant admin without an invite.
 * The lock makes account creation serial, so exactly one can be the first.
 */
export async function verifyRegistration(params: {
  response: RegistrationResponseJSON;
  displayName: string;
  inviteId?: string;
  credentialLabel?: string;
}): Promise<RegistrationOutcome> {
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: params.response,
      // The challenge is checked against what we stored, via the callback form
      // so the lookup is part of verification rather than a separate step.
      expectedChallenge: (challenge) =>
        consumeChallenge(challenge, "registration", null),
      expectedOrigin: env.PASSKEY_ORIGIN,
      expectedRPID: env.PASSKEY_RP_ID,
      requireUserVerification: true,
    });
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "Registration failed.",
    };
  }

  if (!verification.verified || !verification.registrationInfo) {
    return { ok: false, reason: "Registration could not be verified." };
  }

  const { credential, credentialDeviceType, credentialBackedUp } =
    verification.registrationInfo;

  try {
    const result = await db.transaction(async (tx) => {
      // Held until this transaction commits or rolls back; concurrent
      // registrations queue here rather than racing the count below.
      await tx.execute(sql`select pg_advisory_xact_lock(${REGISTRATION_LOCK_KEY})`);

      const [counted] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(users);
      const isFirstUser = (counted?.count ?? 0) === 0;

      // Anyone who is not the first user must present an invite. Re-checked
      // here because the route's check happened before the lock was held.
      if (!isFirstUser && !params.inviteId) {
        throw new Error("Registration requires an invite.");
      }

      const [user] = await tx
        .insert(users)
        .values({
          displayName: params.displayName,
          // A passkey ceremony collects no sign-in name, so one is generated
          // in the same shape the migration gave accounts that predate the
          // column. The account signs in by passkey either way.
          username: `user-${randomBytes(4).toString("hex")}`,
          // The bootstrapping user administers the instance; there is nobody
          // else who could grant it.
          isAdmin: isFirstUser,
        })
        .returning({ id: users.id });

      if (!user) throw new Error("Failed to create user");

      await tx.insert(userProfiles).values({
        userId: user.id,
        timezone: env.DEFAULT_TIMEZONE,
      });

      await tx.insert(userCredentials).values({
        userId: user.id,
        credentialId: credential.id,
        publicKey: Buffer.from(credential.publicKey),
        counter: credential.counter,
        transports: credential.transports ?? [],
        label: params.credentialLabel ?? "Passkey",
        deviceType: credentialDeviceType,
        backedUp: credentialBackedUp,
        lastUsedAt: new Date(),
      });

      if (params.inviteId) {
        const consumed = await consumeInvite(params.inviteId, user.id, tx);
        // Lost the race for this invite — roll the whole account back rather
        // than let one link mint two users.
        if (!consumed) throw new Error("Invite already used");
      }

      return { userId: user.id, isFirstUser };
    });

    return { ok: true, userId: result.userId, isFirstUser: result.isFirstUser };
  } catch (error) {
    // Same guard as `verifyAdditionalCredential`: `credential_id` is unique,
    // and the route hands `reason` straight to the caller. Without this a
    // constraint violation would surface as a raw Postgres message — the leak
    // that guard exists to prevent, one function away.
    if (isUniqueViolation(error)) {
      return { ok: false, reason: "That passkey is already registered." };
    }

    // Everything else is deliberate: the invite and first-user checks inside
    // the transaction signal by throwing, and their messages are written to be
    // shown.
    const message = error instanceof Error ? error.message : "Registration failed.";
    return { ok: false, reason: message };
  }
}

/**
 * Adds an additional passkey to an already-signed-in account.
 * Separate from `verifyRegistration` because no user or profile is created.
 */
export async function verifyAdditionalCredential(params: {
  response: RegistrationResponseJSON;
  userId: string;
  credentialLabel?: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: params.response,
      expectedChallenge: (challenge) =>
        consumeChallenge(challenge, "registration", params.userId),
      expectedOrigin: env.PASSKEY_ORIGIN,
      expectedRPID: env.PASSKEY_RP_ID,
      requireUserVerification: true,
    });
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "Registration failed.",
    };
  }

  if (!verification.verified || !verification.registrationInfo) {
    return { ok: false, reason: "Registration could not be verified." };
  }

  const { credential, credentialDeviceType, credentialBackedUp } =
    verification.registrationInfo;

  try {
    await db.insert(userCredentials).values({
      userId: params.userId,
      credentialId: credential.id,
      publicKey: Buffer.from(credential.publicKey),
      counter: credential.counter,
      transports: credential.transports ?? [],
      label: params.credentialLabel ?? "Passkey",
      deviceType: credentialDeviceType,
      backedUp: credentialBackedUp,
      lastUsedAt: new Date(),
    });
  } catch (error) {
    // `credential_id` is unique. Re-registering an authenticator the account
    // already holds is a thing users do by accident, and it is not a server
    // fault — without this it escaped as a raw 500 instead of the structured
    // error shape every other failure on this route returns.
    if (isUniqueViolation(error)) {
      return { ok: false, reason: "That passkey is already registered." };
    }
    throw error;
  }

  return { ok: true };
}

/**
 * Authentication options.
 *
 * No `allowCredentials`: credentials are discoverable (resident keys), so the
 * authenticator offers the right passkey without the app first revealing which
 * accounts exist.
 */
export async function buildAuthenticationOptions(): Promise<PublicKeyCredentialRequestOptionsJSON> {
  const options = await generateAuthenticationOptions({
    rpID: env.PASSKEY_RP_ID,
    userVerification: "required",
  });

  await storeChallenge(options.challenge, "authentication");
  return options;
}

export type AuthenticationOutcome =
  { ok: true; userId: string } | { ok: false; reason: string };

export async function verifyAuthentication(
  response: AuthenticationResponseJSON,
): Promise<AuthenticationOutcome> {
  const [stored] = await db
    .select({
      id: userCredentials.id,
      userId: userCredentials.userId,
      credentialId: userCredentials.credentialId,
      publicKey: userCredentials.publicKey,
      counter: userCredentials.counter,
      transports: userCredentials.transports,
    })
    .from(userCredentials)
    .where(eq(userCredentials.credentialId, response.id))
    .limit(1);

  if (!stored) return { ok: false, reason: "Unknown credential." };

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: (challenge) =>
        consumeChallenge(challenge, "authentication", null),
      expectedOrigin: env.PASSKEY_ORIGIN,
      expectedRPID: env.PASSKEY_RP_ID,
      credential: {
        id: stored.credentialId,
        publicKey: new Uint8Array(stored.publicKey),
        counter: stored.counter,
        transports: (stored.transports ?? []) as AuthenticatorTransportFuture[],
      },
      requireUserVerification: true,
    });
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "Authentication failed.",
    };
  }

  if (!verification.verified) {
    return { ok: false, reason: "Authentication could not be verified." };
  }

  await db
    .update(userCredentials)
    .set({
      counter: verification.authenticationInfo.newCounter,
      lastUsedAt: new Date(),
    })
    .where(eq(userCredentials.id, stored.id));

  return { ok: true, userId: stored.userId };
}
