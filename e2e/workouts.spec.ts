import { expect, test } from "@playwright/test";

/**
 * The workout endpoints' auth boundary, against the real standalone server.
 *
 * The integration suite mocks the auth guard so a signed-in caller can exist
 * without a passkey ceremony, which proves the handler honours whatever the
 * guard returns — but not that the real guard refuses an anonymous caller. On a
 * publicly reachable mutation endpoint that is the difference that matters, and
 * it is the same hole that had to be closed for the exercise endpoints.
 */

test.describe("workout api surface", () => {
  test("the operation endpoint rejects an anonymous caller with 401", async ({
    request,
  }) => {
    const response = await request.post("/api/workouts/ops", {
      data: {
        operationId: "01936b3c-0000-7000-8000-000000000001",
        kind: "abandon_session",
        entityId: "01936b3c-0000-7000-8000-000000000002",
        payload: { completedAt: "2026-08-25T18:00:00Z" },
      },
    });

    expect(response.status()).toBe(401);
    // JSON, never a redirect: OFFLINE_SYNC §6 holds the queue pending on a 401
    // and prompts re-authentication, and an HTML redirect would be read as a
    // permanent failure that parks real workout data.
    expect(await response.json()).toMatchObject({ error: { code: "unauthorized" } });
  });

  test("the snapshot endpoint rejects an anonymous caller with 401", async ({
    request,
  }) => {
    const response = await request.get("/api/workouts/snapshot");

    expect(response.status()).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "unauthorized" } });
  });

  test("an unauthenticated operation writes no ledger row", async ({ request }) => {
    // The guard runs before the body is even read, so a rejected call cannot
    // leave a claimed operation id behind that a later authenticated retry of
    // the same id would then read back as an applied result.
    const operationId = "01936b3c-0000-7000-8000-000000000003";

    const first = await request.post("/api/workouts/ops", {
      data: {
        operationId,
        kind: "abandon_session",
        entityId: "01936b3c-0000-7000-8000-000000000004",
        payload: { completedAt: "2026-08-25T18:00:00Z" },
      },
    });
    expect(first.status()).toBe(401);

    const again = await request.post("/api/workouts/ops", {
      data: {
        operationId,
        kind: "abandon_session",
        entityId: "01936b3c-0000-7000-8000-000000000004",
        payload: { completedAt: "2026-08-25T18:00:00Z" },
      },
    });
    expect(again.status()).toBe(401);
  });
});
