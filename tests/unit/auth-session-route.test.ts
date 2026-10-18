import { beforeEach, describe, expect, it, vi } from "vitest";

import { EXPECTED_OWNER_HEADER } from "@/lib/auth/expected-owner";

/**
 * `/api/auth/session` is the question the account lifecycle asks. Its answer
 * must never come from a cache — a stored answer is exactly the stale identity
 * the lifecycle exists to catch — and it must answer truthfully even when the
 * caller expected someone else, because that mismatch is what it is asking.
 */

const stubs = vi.hoisted(() => ({
  user: null as null | {
    id: string;
    username: string;
    displayName: string;
    isAdmin: boolean;
  },
  companion: undefined as string | undefined,
  refreshed: [] as string[],
}));

vi.mock("@/server/auth/session", () => ({
  USER_COOKIE_NAME: "cyclefit_user",
  getSessionUser: () => Promise.resolve(stubs.user),
  refreshUserCookie: (id: string) => {
    stubs.refreshed.push(id);
    return Promise.resolve();
  },
}));

vi.mock("@/server/env", () => ({ env: { TRUSTED_PROXY_HOPS: 0 } }));

vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: () =>
        stubs.companion === undefined
          ? undefined
          : { name: "cyclefit_user", value: stubs.companion },
    }),
  headers: () => Promise.resolve(new Headers({ [EXPECTED_OWNER_HEADER]: "user-b" })),
}));

const { GET } = await import("@/app/api/auth/session/route");

const A = { id: "user-a", username: "a", displayName: "A", isAdmin: false };

beforeEach(() => {
  stubs.user = null;
  stubs.companion = undefined;
  stubs.refreshed = [];
});

describe("GET /api/auth/session", () => {
  it("is never stored by a browser or proxy cache", async () => {
    const response = await GET(new Request("http://localhost/api/auth/session"));

    const cacheControl = response.headers.get("cache-control") ?? "";
    expect(cacheControl).toContain("no-store");
    expect(cacheControl).toContain("private");
  });

  it("answers with the real session user even when another owner was expected", async () => {
    stubs.user = A;
    stubs.companion = "user-a";

    const response = await GET(new Request("http://localhost/api/auth/session"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user: A });
  });

  it("answers null for a signed-out visitor", async () => {
    const response = await GET(new Request("http://localhost/api/auth/session"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user: null });
  });

  it("still repairs a missing companion cookie", async () => {
    stubs.user = A;

    await GET(new Request("http://localhost/api/auth/session"));

    expect(stubs.refreshed).toEqual(["user-a"]);
  });
});
