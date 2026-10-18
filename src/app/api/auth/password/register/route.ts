import { NextResponse } from "next/server";
import { z } from "zod";

import { displayNameSchema } from "@/lib/auth/display-name";
import { passwordMatchesUsername, passwordSchema } from "@/lib/auth/password";
import { usernameSchema } from "@/lib/auth/username";
import { findUsableInvite, isFirstUserBootstrap } from "@/server/auth/invites";
import { registerWithPassword } from "@/server/auth/register-account";
import { ScryptBusyError } from "@/server/auth/scrypt-gate";
import { createSession, getSessionUser } from "@/server/auth/session";
import { matchesSetupToken, setupTokenRequired } from "@/server/auth/setup-token";
import { AUTH_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";

/**
 * Account creation: username, display name and password.
 *
 * The first user of an instance registers freely and administers it; everyone
 * after needs an invite. When the operator has set `SETUP_TOKEN`, that first
 * registration needs the token too, presented in the `inviteToken` field.
 * Never cached — it writes a session cookie.
 */
export const dynamic = "force-dynamic";

const bodySchema = z
  .object({
    username: usernameSchema,
    displayName: displayNameSchema,
    password: passwordSchema,
    /**
     * Required for every registration after the first user, and for the first
     * one too when `SETUP_TOKEN` is configured (then it carries that token).
     */
    inviteToken: z.string().trim().min(1).max(200).optional(),
  })
  .superRefine((value, ctx) => {
    // The one content rule: a password that is just the sign-in name is the
    // first thing anyone holding the name would try.
    if (passwordMatchesUsername(value.password, value.username)) {
      ctx.addIssue({
        code: "custom",
        path: ["password"],
        message: "Choose something other than your username.",
      });
    }
  });

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "auth-register", AUTH_RATE_LIMIT);
  if (limited) return limited;

  // Creating a second account while holding a session would silently replace
  // the cookie and strand the first one on this device.
  if (await getSessionUser()) {
    return apiError("bad_request", "Sign out before creating another account.");
  }

  const body = await parseJsonBody(request, bodySchema);
  if (!body.ok) return body.response;

  const bootstrap = await isFirstUserBootstrap();

  let inviteId: string | undefined;
  if (bootstrap && setupTokenRequired()) {
    // Same answer as a missing invite: the response must not say whether a
    // token exists, let alone how close a guess was.
    if (!matchesSetupToken(body.data.inviteToken)) {
      return apiError("forbidden", "Registration requires an invite.");
    }
  } else if (!bootstrap) {
    const { inviteToken } = body.data;
    if (!inviteToken) return apiError("forbidden", "Registration requires an invite.");

    const found = await findUsableInvite(inviteToken);
    if (!found)
      return apiError("forbidden", "This invite is invalid, used, or expired.");
    inviteId = found;
  }

  // `bootstrap` above only decides whether to ask for an invite at all. The
  // authoritative first-user decision is made inside the transaction, under a
  // lock — this check is necessarily stale.
  let result: Awaited<ReturnType<typeof registerWithPassword>>;
  try {
    result = await registerWithPassword({
      username: body.data.username,
      displayName: body.data.displayName,
      password: body.data.password,
      ...(inviteId ? { inviteId } : {}),
    });
  } catch (error) {
    // The hash line is full: say so at once rather than queue behind a flood.
    if (error instanceof ScryptBusyError) {
      return apiError("rate_limited", "Too many requests. Try again shortly.", {
        headers: { "Retry-After": "2" },
      });
    }
    throw error;
  }

  if (!result.ok) {
    if (result.reason === "username_taken") {
      // Tells a caller that a name exists, which is acceptable here and only
      // here: reaching this point needs the bootstrap window or a valid
      // invite, and sign-in stays generic.
      return apiError("conflict", "That username is taken.");
    }
    if (result.reason === "invite_required") {
      return apiError("forbidden", "Registration requires an invite.");
    }
    return apiError("forbidden", "This invite is invalid, used, or expired.");
  }

  await createSession(result.userId);
  return NextResponse.json({ ok: true, isFirstUser: result.isFirstUser });
}
