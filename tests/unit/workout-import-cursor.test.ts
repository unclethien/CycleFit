import { createHmac } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The discovery cursor, verified before anything reaches SQL.
 *
 * Cursors here are signed with the test secret exactly as the server signs
 * them, so what is under test is what happens AFTER a signature verifies: a
 * position Postgres would refuse to read as a `timestamptz` must be refused as
 * a bad cursor, not passed on to become a driver error and a 500. The database
 * is stubbed; a cursor that reaches the page query shows as a call to it.
 */

const SECRET = "unit-test-secret-value-0123456789abcdef";
const USER_ID = "0192f2f0-0000-7000-8000-0000000000aa";
const RUN_ID = "0192f2f0-0000-7000-8000-0000000000bb";

const stubs = vi.hoisted(() => ({ transaction: vi.fn(), page: vi.fn() }));

vi.mock("@/server/env", () => ({ env: { AUTH_SECRET: SECRET } }));
vi.mock("@/server/db/client", () => ({ db: { transaction: stubs.transaction } }));
vi.mock("@/server/repositories/workout-imports", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listRunSummaries: stubs.page,
}));

const { listWorkoutImports } = await import("@/server/services/workout-import");

function sign(body: object, userId = USER_ID): string {
  const encoded = Buffer.from(JSON.stringify(body)).toString("base64url");
  const signature = createHmac("sha256", SECRET)
    .update("cyclefit/workout-import-cursor/v1\n")
    .update(`${userId}\n`)
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${signature}`;
}

const cursorAt = (t: string) => sign({ f: "pending", t, i: RUN_ID });

beforeEach(() => {
  vi.resetAllMocks();
  stubs.transaction.mockImplementation((body: (tx: unknown) => unknown) => body({}));
  stubs.page.mockResolvedValue([]);
});

describe("a signed discovery cursor", () => {
  it.each([
    "2026-07-01T09:00:00.123456Z",
    "2024-02-29T23:59:59.999999Z",
    "0001-01-01T00:00:00.000000Z",
    "9999-12-31T23:59:59.999999Z",
  ])("resumes after %s", async (t) => {
    const outcome = await listWorkoutImports(USER_ID, {
      filter: "pending",
      cursor: cursorAt(t),
    });

    expect(outcome).toEqual({ ok: true, page: { runs: [], nextCursor: null } });
    expect(stubs.page).toHaveBeenCalledWith({}, USER_ID, {
      pendingOnly: true,
      after: { startedAt: t, id: RUN_ID },
      limit: 21,
    });
  });

  it.each([
    ["the 30th of February", "2026-02-30T00:00:00.000000Z"],
    ["the 29th of February in a common year", "2026-02-29T00:00:00.000000Z"],
    ["the 31st of April", "2026-04-31T00:00:00.000000Z"],
    ["hour 24", "2026-07-01T24:00:00.000000Z"],
    ["a leap second", "2026-06-30T23:59:60.000000Z"],
    ["month 13", "2026-13-01T00:00:00.000000Z"],
    ["day 0", "2026-07-00T00:00:00.000000Z"],
    ["year 0", "0000-01-01T00:00:00.000000Z"],
    ["milliseconds only", "2026-07-01T09:00:00.123Z"],
    ["an offset instead of Z", "2026-07-01T09:00:00.123456+00:00"],
  ])("refuses %s before the database sees it", async (_label, t) => {
    const outcome = await listWorkoutImports(USER_ID, {
      filter: "pending",
      cursor: cursorAt(t),
    });

    expect(outcome).toEqual({ ok: false, reason: "invalid_cursor" });
    expect(stubs.transaction).not.toHaveBeenCalled();
  });

  it("refuses a valid position signed for another account", async () => {
    const cursor = sign(
      { f: "pending", t: "2026-07-01T09:00:00.123456Z", i: RUN_ID },
      "0192f2f0-0000-7000-8000-0000000000cc",
    );

    expect(await listWorkoutImports(USER_ID, { filter: "pending", cursor })).toEqual({
      ok: false,
      reason: "invalid_cursor",
    });
    expect(stubs.transaction).not.toHaveBeenCalled();
  });
});
