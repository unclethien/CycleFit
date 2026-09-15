import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  MAX_PREPARATION_TOKEN_LENGTH,
  serializePreparationFacts,
  workoutPreparationFactsSchema,
  type WorkoutPreparationFacts,
} from "@/lib/workouts/workout-preparation";
import { env } from "@/server/env";

/**
 * Signing and verifying the facts a shorter workout may be chosen from.
 *
 * The same construction as the recovery token — HMAC-SHA256 over a domain tag
 * and the body, `base64url(body).base64url(signature)` — and deliberately a
 * SEPARATE domain. Reusing the recovery tag would make either token spendable
 * as the other, and the two say completely different things: one confirms a
 * user's choice of original plan within fifteen minutes, the other states what
 * a plan contained, possibly a fortnight ago.
 *
 * There is no expiry, because a workout begun in airplane mode may not sync
 * until the user is next on wifi. Refusing it then would park real training as
 * unverifiable, and the facts do not go stale: they describe one revision of
 * one day, and the server checks them against that revision anyway.
 */

const DOMAIN_TAG = "cyclefit/workout-preparation/v1\n";

function signature(body: string, key: string): Buffer {
  return createHmac("sha256", key).update(DOMAIN_TAG).update(body).digest();
}

/**
 * The keys a proof may have been signed with, current first.
 *
 * `WORKOUT_PREPARATION_PREVIOUS_KEY` exists only so an `AUTH_SECRET` rotation
 * does not strand starts already queued on a device (docs/TRUENAS_DEPLOYMENT.md,
 * "Rotating `AUTH_SECRET`").
 * It is read here and nowhere else: it authenticates no user, opens no session
 * and cannot confirm a recovery.
 */
function verificationKeys(): string[] {
  const previous = env.WORKOUT_PREPARATION_PREVIOUS_KEY;
  return previous ? [env.AUTH_SECRET, previous] : [env.AUTH_SECRET];
}

export function signPreparationProof(facts: WorkoutPreparationFacts): string {
  const body = Buffer.from(
    serializePreparationFacts(workoutPreparationFactsSchema.parse(facts)),
    "utf8",
  ).toString("base64url");
  const token = `${body}.${signature(body, env.AUTH_SECRET).toString("base64url")}`;
  if (token.length > MAX_PREPARATION_TOKEN_LENGTH)
    // Unreachable for any plan the schema accepts: forty bounded slots and
    // forty bounded groups leave better than half the budget unused. A loud
    // failure is still better than minting a token this build would refuse.
    throw new Error("The workout preparation proof is too large to sign.");
  return token;
}

/**
 * The proof for these facts, or null when they are not facts a proof may state.
 *
 * The bounded half of signing, for the snapshot: a day with more slots or
 * groups than the schema admits simply gets no proof, so the duration chooser
 * asks for an online refresh and Start is untouched. Throwing there would take
 * the whole of Today's plan down over a feature the user had not asked for.
 * `MAX_EXERCISES_PER_DAY` keeps a real day well inside the bound, so this is a
 * guard on the ceiling rather than a path a plan reaches.
 */
export function preparationProofFor(facts: unknown): string | null {
  const parsed = workoutPreparationFactsSchema.safeParse(facts);
  return parsed.success ? signPreparationProof(parsed.data) : null;
}

/** The facts a proof states, or null when it states nothing this server signed. */
export function verifyPreparationProof(token: string): WorkoutPreparationFacts | null {
  if (
    typeof token !== "string" ||
    token.length > MAX_PREPARATION_TOKEN_LENGTH ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)
  )
    return null;
  const [body, encodedSignature] = token.split(".");
  if (!body || !encodedSignature) return null;

  const received = Buffer.from(encodedSignature, "base64url");
  const accepted = verificationKeys().some((key) => {
    const expected = signature(body, key);
    return received.length === expected.length && timingSafeEqual(received, expected);
  });
  if (!accepted) return null;

  try {
    const parsed = workoutPreparationFactsSchema.safeParse(
      JSON.parse(Buffer.from(body, "base64url").toString("utf8")),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
