import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The sign-in route's three throttles, in the order a request meets them.
 *
 * A wrong password costs the guesser, never the owner: failures are counted per
 * account AND per client, the first few are free, and a success forgets them.
 * Across the whole instance there is a ceiling on failures too, because each
 * attempt costs a memory-hard hash. The password check itself is a stub here; what is under
 * test is when it is, and is not, reached.
 */

const stubs = vi.hoisted(() => ({
  authenticate: vi.fn(),
  createSession: vi.fn(),
  sweep: vi.fn(),
  env: {
    TRUSTED_PROXY_HOPS: 1,
    TRUST_CF_CONNECTING_IP: false,
    APP_URL: "https://cyclefit.example.com",
    ALLOWED_ORIGINS: [] as string[],
  },
}));

vi.mock("@/server/env", () => ({ env: stubs.env }));
vi.mock("@/server/db/client", () => ({ db: {} }));
vi.mock("@/server/auth/password", () => ({
  authenticateWithPassword: stubs.authenticate,
}));
vi.mock("@/server/auth/session", () => ({
  createSession: stubs.createSession,
  sweepExpiredSessions: stubs.sweep,
}));

const { POST } = await import("@/app/api/auth/password/login/route");
const { ScryptBusyError } = await import("@/server/auth/scrypt-gate");
const {
  checkRateLimit,
  LOGIN_FAILURE_POLICY,
  LOGIN_GLOBAL_RATE_LIMIT,
  MUTATION_RATE_LIMIT,
  resetRateLimits,
} = await import("@/server/http/rate-limit");

function signIn(
  username: string,
  address = "203.0.113.7",
  password = "wrong-password",
) {
  return POST(
    new Request("https://cyclefit.example.com/api/auth/password/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": address,
      },
      body: JSON.stringify({ username, password }),
    }),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  resetRateLimits();
  stubs.authenticate.mockResolvedValue(null);
  stubs.createSession.mockResolvedValue("token");
  stubs.sweep.mockResolvedValue(undefined);
});

describe("POST /api/auth/password/login", () => {
  it("signs a correct password in and starts a session", async () => {
    stubs.authenticate.mockResolvedValue("user-1");

    const response = await signIn("thien", "203.0.113.7", "right-password");

    expect(response.status).toBe(200);
    expect(stubs.createSession).toHaveBeenCalledWith("user-1");
  });

  it("answers a wrong password with one flat message", async () => {
    const response = await signIn("thien");

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      error: { message: "Sign-in failed." },
    });
    expect(stubs.createSession).not.toHaveBeenCalled();
  });

  it("keeps the first failures free: five typos never lock anyone", async () => {
    for (let attempt = 0; attempt < LOGIN_FAILURE_POLICY.freeFailures; attempt += 1) {
      expect((await signIn("thien")).status).toBe(401);
    }

    stubs.authenticate.mockResolvedValue("user-1");
    expect((await signIn("thien", "203.0.113.7", "right-password")).status).toBe(200);
  });

  it("delays a name from a client that keeps failing, before any hashing", async () => {
    for (let attempt = 0; attempt <= LOGIN_FAILURE_POLICY.freeFailures; attempt += 1) {
      await signIn("thien");
    }
    stubs.authenticate.mockClear();

    const response = await signIn("thien");

    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    // The wait is enforced without spending a hash on the attempt.
    expect(stubs.authenticate).not.toHaveBeenCalled();
  });

  it("never delays the owner on another network", async () => {
    for (let attempt = 0; attempt < 12; attempt += 1)
      await signIn("thien", "203.0.113.7");
    expect((await signIn("thien", "203.0.113.7")).status).toBe(429);

    stubs.authenticate.mockResolvedValue("user-1");
    const owner = await signIn("thien", "198.51.100.2", "right-password");

    expect(owner.status).toBe(200);
  });

  it("forgets the failures after a success", async () => {
    for (let attempt = 0; attempt < LOGIN_FAILURE_POLICY.freeFailures; attempt += 1) {
      await signIn("thien");
    }
    stubs.authenticate.mockResolvedValue("user-1");
    await signIn("thien", "203.0.113.7", "right-password");
    stubs.authenticate.mockResolvedValue(null);

    // Counting restarted: the free failures are available again.
    for (let attempt = 0; attempt < LOGIN_FAILURE_POLICY.freeFailures; attempt += 1) {
      expect((await signIn("thien")).status).toBe(401);
    }
  });

  it("treats the name case-insensitively when counting", async () => {
    for (let attempt = 0; attempt <= LOGIN_FAILURE_POLICY.freeFailures; attempt += 1) {
      await signIn(attempt % 2 === 0 ? "Thien" : "thien");
    }

    expect((await signIn("THIEN")).status).toBe(429);
  });

  it("caps a flood of random names from many addresses at the global ceiling", async () => {
    let refused = 0;
    let reached = 0;

    for (let index = 0; index < LOGIN_GLOBAL_RATE_LIMIT.limit + 50; index += 1) {
      // A fresh address and name every time: neither per-address nor per-name
      // state can see this.
      const response = await signIn(
        `name-${String(index)}`,
        `2001:db8:${index.toString(16)}::1`,
      );
      if (response.status === 429) refused += 1;
      else reached += 1;
    }

    expect(reached).toBe(LOGIN_GLOBAL_RATE_LIMIT.limit);
    expect(refused).toBe(50);
    expect(stubs.authenticate).toHaveBeenCalledTimes(LOGIN_GLOBAL_RATE_LIMIT.limit);
  });

  it("keeps the global ceiling full however many client addresses arrive after it", async () => {
    for (let index = 0; index < LOGIN_GLOBAL_RATE_LIMIT.limit; index += 1) {
      await signIn(`name-${String(index)}`, `2001:db8:${index.toString(16)}::1`);
    }
    expect((await signIn("late-name", "2001:dba::1")).status).toBe(429);

    // More distinct addresses than the per-address map holds: before the
    // ceiling had a store of its own, this churn evicted it and reopened it.
    for (let index = 0; index <= 10_000; index += 1) {
      checkRateLimit(
        `mutation:10.${String(index >> 8)}.${String(index & 0xff)}.1`,
        MUTATION_RATE_LIMIT,
      );
    }
    stubs.authenticate.mockClear();

    expect((await signIn("later-name", "2001:dbb::1")).status).toBe(429);
    expect(stubs.authenticate).not.toHaveBeenCalled();
  });

  it("lets a correct sign-in through while failures from many addresses are still under the ceiling", async () => {
    const failuresSoFar = LOGIN_GLOBAL_RATE_LIMIT.limit - 10;
    for (let index = 0; index < failuresSoFar; index += 1) {
      expect(
        (await signIn(`name-${String(index)}`, `2001:db8:${index.toString(16)}::1`))
          .status,
      ).toBe(401);
    }

    stubs.authenticate.mockResolvedValue("user-1");
    const owner = await signIn("thien", "198.51.100.2", "right-password");

    expect(owner.status).toBe(200);
    expect(stubs.createSession).toHaveBeenCalledWith("user-1");
  });

  it("never counts a correct sign-in toward the global ceiling", async () => {
    stubs.authenticate.mockResolvedValue("user-1");
    // Far more correct sign-ins than the ceiling, each from its own address so
    // the per-address rule is not what is being measured.
    for (let index = 0; index < LOGIN_GLOBAL_RATE_LIMIT.limit * 2; index += 1) {
      const response = await signIn(
        "thien",
        `2001:db8:${index.toString(16)}::1`,
        "right-password",
      );
      expect(response.status).toBe(200);
    }

    // The whole failure budget is still there afterwards.
    stubs.authenticate.mockResolvedValue(null);
    for (let index = 0; index < LOGIN_GLOBAL_RATE_LIMIT.limit; index += 1) {
      expect(
        (await signIn(`name-${String(index)}`, `2001:db9:${index.toString(16)}::1`))
          .status,
      ).toBe(401);
    }
    expect((await signIn("late-name", "2001:dba::1")).status).toBe(429);
  });

  it("does not spend the global ceiling on a body it cannot read or a refused hash", async () => {
    const malformed = await POST(
      new Request("https://cyclefit.example.com/api/auth/password/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "203.0.113.9",
        },
        body: "{not json",
      }),
    );
    expect(malformed.status).toBe(400);

    stubs.authenticate.mockRejectedValue(new ScryptBusyError());
    expect((await signIn("busy", "203.0.113.10")).status).toBe(429);
    stubs.authenticate.mockResolvedValue(null);

    // Only these failures count: exactly the ceiling's worth are served.
    let served = 0;
    for (let index = 0; index < LOGIN_GLOBAL_RATE_LIMIT.limit + 5; index += 1) {
      const response = await signIn(
        `name-${String(index)}`,
        `2001:db8:${index.toString(16)}::1`,
      );
      if (response.status === 401) served += 1;
    }
    expect(served).toBe(LOGIN_GLOBAL_RATE_LIMIT.limit);
  });

  it("answers 429 at once when the hash line is full", async () => {
    stubs.authenticate.mockRejectedValue(new ScryptBusyError());

    const response = await signIn("thien");

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("2");
    // A refused hash is not a wrong password, so it counts against no one.
    stubs.authenticate.mockResolvedValue(null);
    for (let attempt = 0; attempt < LOGIN_FAILURE_POLICY.freeFailures; attempt += 1) {
      expect((await signIn("thien")).status).toBe(401);
    }
  });

  it("refuses a write that did not come from the app", async () => {
    const response = await POST(
      new Request("https://cyclefit.example.com/api/auth/password/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example.net",
        },
        body: JSON.stringify({ username: "thien", password: "x" }),
      }),
    );

    expect(response.status).toBe(403);
    expect(stubs.authenticate).not.toHaveBeenCalled();
  });
});
