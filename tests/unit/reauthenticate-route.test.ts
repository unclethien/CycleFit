import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Confirming it's you.
 *
 * The route's only effect is the short-lived "recent" cookie, so what matters is
 * who can earn it: the signed-in account's own password or one of its own
 * passkeys, at a speed that a stolen session cookie cannot use to guess.
 */

const stubs = vi.hoisted(() => ({
  user: { id: "user-1", username: "thien", displayName: "Thien", isAdmin: false } as {
    id: string;
    username: string;
    displayName: string;
    isAdmin: boolean;
  } | null,
  authenticate: vi.fn(),
  verifyPasskey: vi.fn(),
  mark: vi.fn(),
  env: {
    TRUSTED_PROXY_HOPS: 1,
    APP_URL: "https://cyclefit.example.com",
    ALLOWED_ORIGINS: [] as string[],
  },
}));

vi.mock("@/server/env", () => ({ env: stubs.env }));
vi.mock("@/server/db/client", () => ({ db: {} }));
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () =>
    Promise.resolve(
      stubs.user
        ? { ok: true, user: stubs.user }
        : {
            ok: false,
            response: new Response(null, { status: 401 }),
          },
    ),
}));
vi.mock("@/server/auth/password", () => ({
  authenticateWithPassword: stubs.authenticate,
}));
vi.mock("@/server/auth/session", () => ({ markRecentAuth: stubs.mark }));
vi.mock("@/server/auth/webauthn", () => ({
  verifyAuthentication: stubs.verifyPasskey,
}));

const { POST } = await import("@/app/api/auth/reauthenticate/route");
const { ScryptBusyError } = await import("@/server/auth/scrypt-gate");
const { LOGIN_FAILURE_POLICY, resetRateLimits } =
  await import("@/server/http/rate-limit");

const ASSERTION = {
  id: "cred",
  rawId: "cred",
  type: "public-key",
  response: { clientDataJSON: "x", authenticatorData: "y", signature: "z" },
};

function post(body: unknown) {
  return POST(
    new Request("https://cyclefit.example.com/api/auth/reauthenticate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.7",
      },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  resetRateLimits();
  stubs.user = {
    id: "user-1",
    username: "thien",
    displayName: "Thien",
    isAdmin: false,
  };
  stubs.authenticate.mockResolvedValue("user-1");
  stubs.verifyPasskey.mockResolvedValue({ ok: true, userId: "user-1" });
  stubs.mark.mockResolvedValue(undefined);
});

describe("POST /api/auth/reauthenticate", () => {
  it("marks the session after a right password for this account", async () => {
    const response = await post({ kind: "password", password: "right" });

    expect(response.status).toBe(200);
    expect(stubs.authenticate).toHaveBeenCalledWith(
      expect.anything(),
      "thien",
      "right",
    );
    expect(stubs.mark).toHaveBeenCalledTimes(1);
  });

  it("marks the session after a passkey that belongs to this account", async () => {
    const response = await post({ kind: "passkey", response: ASSERTION });

    expect(response.status).toBe(200);
    expect(stubs.mark).toHaveBeenCalledTimes(1);
  });

  it("refuses a passkey that belongs to someone else", async () => {
    stubs.verifyPasskey.mockResolvedValue({ ok: true, userId: "user-2" });

    const response = await post({ kind: "passkey", response: ASSERTION });

    expect(response.status).toBe(401);
    expect(stubs.mark).not.toHaveBeenCalled();
  });

  it("refuses a wrong password and a failed assertion", async () => {
    stubs.authenticate.mockResolvedValue(null);
    stubs.verifyPasskey.mockResolvedValue({ ok: false });

    expect((await post({ kind: "password", password: "wrong" })).status).toBe(401);
    expect((await post({ kind: "passkey", response: ASSERTION })).status).toBe(401);
    expect(stubs.mark).not.toHaveBeenCalled();
  });

  it("slows repeated wrong passwords before any hashing", async () => {
    stubs.authenticate.mockResolvedValue(null);
    for (let attempt = 0; attempt <= LOGIN_FAILURE_POLICY.freeFailures; attempt += 1) {
      await post({ kind: "password", password: "wrong" });
    }
    stubs.authenticate.mockClear();

    const response = await post({ kind: "password", password: "right" });

    expect(response.status).toBe(429);
    expect(stubs.authenticate).not.toHaveBeenCalled();
    expect(stubs.mark).not.toHaveBeenCalled();
  });

  it("answers 429 rather than queueing when the hash line is full", async () => {
    stubs.authenticate.mockRejectedValue(new ScryptBusyError());

    const response = await post({ kind: "password", password: "right" });

    expect(response.status).toBe(429);
    expect(stubs.mark).not.toHaveBeenCalled();
  });

  it("needs a session", async () => {
    stubs.user = null;

    const response = await post({ kind: "password", password: "right" });

    expect(response.status).toBe(401);
    expect(stubs.authenticate).not.toHaveBeenCalled();
  });

  it("refuses a body that is neither kind", async () => {
    const response = await post({ kind: "email", password: "right" });

    expect(response.status).toBe(400);
  });
});
