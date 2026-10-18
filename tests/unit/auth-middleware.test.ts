import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ACCOUNT_MISMATCH_REASON,
  EXPECTED_OWNER_HEADER,
} from "@/lib/auth/expected-owner";

/**
 * The expected-owner header is optional, but once a request carries it the
 * guard must refuse to act for anyone else. Two tabs share one session cookie,
 * so a request built for A can reach the server after another tab signed in as
 * B; without this check it would read or write B's account on A's behalf.
 */

const stubs = vi.hoisted(() => ({
  user: null as null | {
    id: string;
    username: string;
    displayName: string;
    isAdmin: boolean;
  },
  headers: new Headers(),
  recent: false,
}));

// The guard's error helper reads the validated environment at import.
vi.mock("@/server/env", () => ({ env: {} }));

vi.mock("@/server/auth/session", () => ({
  getSessionUser: () => Promise.resolve(stubs.user),
  hasRecentAuth: () => Promise.resolve(stubs.recent),
}));

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(stubs.headers),
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
}));

const { requireApiAdmin, requireApiUser, requireRecentAuth } =
  await import("@/server/auth/middleware");

const A = { id: "user-a", username: "a", displayName: "A", isAdmin: true };

beforeEach(() => {
  stubs.user = A;
  stubs.headers = new Headers();
  stubs.recent = false;
});

describe("requireApiUser", () => {
  it("allows a request that names no expected owner", async () => {
    const auth = await requireApiUser();

    expect(auth).toEqual({ ok: true, user: A });
  });

  it("allows a request whose expected owner is the session user", async () => {
    stubs.headers = new Headers({ [EXPECTED_OWNER_HEADER]: "user-a" });

    expect(await requireApiUser()).toEqual({ ok: true, user: A });
  });

  it("refuses with 403 when the session belongs to someone else", async () => {
    stubs.headers = new Headers({ [EXPECTED_OWNER_HEADER]: "user-b" });

    const auth = await requireApiUser();

    expect(auth.ok).toBe(false);
    if (auth.ok) return;
    expect(auth.response.status).toBe(403);
    const body = (await auth.response.json()) as {
      error: { code: string; details?: { reason?: string } };
    };
    expect(body.error.code).toBe("forbidden");
    expect(body.error.details?.reason).toBe(ACCOUNT_MISMATCH_REASON);
  });

  it("treats an empty expected owner as a mismatch rather than as absent", async () => {
    stubs.headers = new Headers({ [EXPECTED_OWNER_HEADER]: "" });

    const auth = await requireApiUser();

    expect(auth.ok).toBe(false);
    if (!auth.ok) expect(auth.response.status).toBe(403);
  });

  it("still answers 401 when nobody is signed in, whatever the header says", async () => {
    stubs.user = null;
    stubs.headers = new Headers({ [EXPECTED_OWNER_HEADER]: "user-a" });

    const auth = await requireApiUser();

    expect(auth.ok).toBe(false);
    if (!auth.ok) expect(auth.response.status).toBe(401);
  });

  it("applies the same comparison to the admin guard", async () => {
    stubs.headers = new Headers({ [EXPECTED_OWNER_HEADER]: "user-b" });

    const auth = await requireApiAdmin();

    expect(auth.ok).toBe(false);
    if (!auth.ok) expect(auth.response.status).toBe(403);
  });
});

describe("requireRecentAuth", () => {
  it("lets a recently confirmed session through", async () => {
    stubs.recent = true;

    expect(await requireRecentAuth()).toBeNull();
  });

  it("asks a session that has gone quiet to confirm, with a code the client acts on", async () => {
    const response = await requireRecentAuth();

    expect(response?.status).toBe(403);
    const body = (await response?.json()) as { error: { code: string } };
    expect(body.error.code).toBe("reauth_required");
  });
});
