import "server-only";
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
import { and, eq, gt, isNull, lt } from "drizzle-orm";

import { db } from "@/server/db/client";
import { isUniqueViolation } from "@/server/db/errors";
import { authChallenges, userCredentials } from "@/server/db/schema";
import { env } from "@/server/env";

/**
 * WebAuthn ceremonies (@simplewebauthn v13).
 *
 * v13 notes worth keeping visible, because stale snippets are everywhere:
 * `userID` is a Uint8Array (v10+), the credential type is `WebAuthnCredential`
 * (renamed from `AuthenticatorDevice` in v11), and `verifyRegistrationResponse`
 * returns the credential nested under `registrationInfo.credential`.
 */

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

/** What a caller is told when a registration does not verify, whatever the cause. */
const REGISTRATION_FAILED = "That passkey could not be added. Try again.";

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
    // Absent only for a sign-in, which is answered by whichever discoverable
    // credential the authenticator offers.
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
 * decorative. Every registration challenge carries the id of the user adding
 * the passkey — accounts are created with a password, so a registration
 * ceremony always has a signed-in user — while a sign-in challenge carries
 * null. Matching on it means a challenge cannot cross between those uses: on a
 * shared browser, an add-passkey ceremony started by one user cannot be
 * completed against whoever happens to hold the session when the response
 * comes back.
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
 * Registration options for a signed-in user adding a passkey.
 *
 * Accounts are created with a username and password, so there is always a user
 * row by the time a passkey is registered — a registration ceremony is never
 * anonymous.
 */
export async function buildRegistrationOptions(params: {
  userName: string;
  userDisplayName: string;
  userId: string;
}): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const existing = await db
    .select({
      credentialId: userCredentials.credentialId,
      transports: userCredentials.transports,
    })
    .from(userCredentials)
    .where(eq(userCredentials.userId, params.userId));

  const options = await generateRegistrationOptions({
    rpName: env.PASSKEY_RP_NAME,
    rpID: env.PASSKEY_RP_ID,
    // v10+: Uint8Array, not a string.
    userID: new TextEncoder().encode(params.userId),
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

/** Adds a passkey to an already-signed-in account. */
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
    // The library's own message names the check that failed — challenge,
    // origin, RP ID, counter — which tells a prober what to adjust. The caller
    // gets one fixed sentence; the detail stays in the log.
    console.warn("Passkey registration was rejected.", error);
    return { ok: false, reason: REGISTRATION_FAILED };
  }

  if (!verification.verified || !verification.registrationInfo) {
    return { ok: false, reason: REGISTRATION_FAILED };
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
    console.warn("Passkey authentication was rejected.", error);
    return { ok: false, reason: "Authentication failed." };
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
