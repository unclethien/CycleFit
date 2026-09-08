import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { env } from "@/server/env";

const claimsSchema = z.strictObject({
  userId: z.uuid(),
  operationId: z.uuid(),
  entityId: z.uuid(),
  payloadHash: z.string().regex(/^[a-f0-9]{64}$/),
  cycleId: z.uuid(),
  workoutDayId: z.uuid(),
  revision: z.int().nonnegative(),
  plannedFor: z.iso.date(),
  snapshotHash: z.string().regex(/^[a-f0-9]{64}$/),
  expiresAt: z.int().positive(),
});
export type RecoveryTokenClaims = z.infer<typeof claimsSchema>;
export const RECOVERY_TOKEN_LIFETIME_MS = 15 * 60 * 1000;

function signature(body: string): Buffer {
  return createHmac("sha256", env.AUTH_SECRET)
    .update("cyclefit/workout-recovery/v1\n")
    .update(body)
    .digest();
}

export function signRecoveryToken(
  claims: Omit<RecoveryTokenClaims, "expiresAt">,
): string {
  const body = Buffer.from(
    JSON.stringify(
      claimsSchema.parse({
        ...claims,
        expiresAt: Date.now() + RECOVERY_TOKEN_LIFETIME_MS,
      }),
    ),
  ).toString("base64url");
  return `${body}.${signature(body).toString("base64url")}`;
}

/** Expired signatures remain verifiable only for an already-committed exact replay. */
export function verifyRecoveryToken(
  token: string,
  allowExpired = false,
): RecoveryTokenClaims | null {
  if (token.length > 2048 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token))
    return null;
  const [body, encodedSignature] = token.split(".");
  if (!body || !encodedSignature) return null;
  const received = Buffer.from(encodedSignature, "base64url");
  const expected = signature(body);
  if (received.length !== expected.length || !timingSafeEqual(received, expected))
    return null;
  try {
    const parsed = claimsSchema.safeParse(
      JSON.parse(Buffer.from(body, "base64url").toString("utf8")),
    );
    if (!parsed.success || (!allowExpired && parsed.data.expiresAt <= Date.now()))
      return null;
    return parsed.data;
  } catch {
    return null;
  }
}
