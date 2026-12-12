import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  bodyweightEntries,
  exerciseLogs,
  setLogs,
  users,
  workoutSessions,
} from "@/server/db/schema";
import { apiError } from "@/server/http/request";
import { refreshSessionRecords } from "@/server/services/records";
import { readBodyweightSeries } from "@/server/stats/repository";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import { resetWorkouts, seedPlan, type SeededPlan } from "../fixtures/workout-plan";

/**
 * The stats endpoints at the HTTP boundary, against real Postgres.
 *
 * The repository suite proves the arithmetic. What is left to prove here is the
 * boundary itself: that a window parameter is validated rather than trusted
 * into a date, that an unauthenticated read is refused, and that the payload
 * the screens consume has the shape they expect. Only the auth guard is mocked.
 */

const signedInUser = { id: "", displayName: "Lifter", isAdmin: false };
let authenticated = true;

vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () =>
    Promise.resolve(
      authenticated
        ? { ok: true, user: signedInUser }
        : { ok: false, response: apiError("unauthorized", "Sign in required.") },
    ),
}));

const { GET: getHeatmap } = await import("@/app/api/stats/heatmap/route");
const { GET: getMuscles } = await import("@/app/api/stats/muscles/route");
const { GET: getExercises } = await import("@/app/api/stats/exercises/route");
const { GET: getSeries } =
  await import("@/app/api/stats/exercise/[exerciseId]/e1rm/route");
const { GET: getBodyweight, MAX_BODYWEIGHT_POINTS } =
  await import("@/app/api/stats/bodyweight/route");
const { GET: getRecords } = await import("@/app/api/stats/records/route");

let catalog: SeededCatalog;
let plan: SeededPlan;

const request = (path: string): Request => new Request(`http://localhost${path}`);

/** One completed session of one exercise, written straight to the tables. */
async function logSession(
  exerciseId: string,
  sets: { loadKg: string; reps: number }[],
  userId: string = signedInUser.id,
): Promise<string> {
  const sessionId = uuidv7();
  const logId = uuidv7();
  const startedAt = new Date(Date.now() - 24 * 60 * 60 * 1000);

  await db.insert(workoutSessions).values({
    id: sessionId,
    userId,
    cycleId: plan.cycleId,
    status: "completed",
    startedAt,
    completedAt: startedAt,
    timezone: "UTC",
  });
  await db.insert(exerciseLogs).values({
    id: logId,
    sessionId,
    exerciseId,
    position: 1,
    exerciseNameSnapshot: "Fixture Exercise",
    exerciseSlugSnapshot: "fixture-exercise",
    exerciseModalitySnapshot: "strength",
    exerciseLateralitySnapshot: "bilateral",
  });
  await db.insert(setLogs).values(
    sets.map((set, index) => ({
      id: uuidv7(),
      exerciseLogId: logId,
      setNumber: index + 1,
      completed: true,
      isWarmup: false,
      loadKg: set.loadKg,
      reps: set.reps,
      completedAt: startedAt,
    })),
  );

  return sessionId;
}

/**
 * A finished session whose records were settled by the service the finish path
 * calls, so the route is read against what the write path decided.
 */
async function holdRecords(owner: string, exerciseIndex: number): Promise<void> {
  const sessionId = await logSession(
    catalog.idByIndex[exerciseIndex] as string,
    [{ loadKg: "60.00", reps: 5 }],
    owner,
  );
  await db.transaction(async (tx) => {
    await refreshSessionRecords(tx, owner, sessionId);
  });
}

beforeEach(async () => {
  authenticated = true;
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  signedInUser.id = uuidv7();
  await db
    .insert(users)
    .values({ id: signedInUser.id, username: "stats-routes-1", displayName: "Lifter" });
  plan = await seedPlan({ userId: signedInUser.id, catalog });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

describe("GET /api/stats/heatmap", () => {
  it("returns the training days inside the requested window", async () => {
    await logSession(catalog.idByIndex[0] as string, [{ loadKg: "60.00", reps: 5 }]);

    const response = await getHeatmap(request("/api/stats/heatmap?weeks=26"));
    const body = (await response.json()) as {
      weeks: number;
      since: string;
      days: { date: string; sets: number }[];
    };

    expect(response.status).toBe(200);
    expect(body.weeks).toBe(26);
    expect(body.days).toHaveLength(1);
    expect(body.days[0]?.sets).toBe(1);
    // The window the grid opens on, and the reason it is stated: a whole local
    // day, on the Monday the oldest column starts, so the tiles above the grid
    // count the same days the squares draw.
    expect(body.since).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(new Date(`${body.since}T12:00:00Z`).getUTCDay()).toBe(1);
  });

  it("defaults the window rather than requiring the caller to state it", async () => {
    const response = await getHeatmap(request("/api/stats/heatmap"));

    expect(response.status).toBe(200);
    expect(((await response.json()) as { weeks: number }).weeks).toBe(26);
  });

  it("refuses a window it will not draw instead of turning it into a date", async () => {
    for (const query of ["weeks=0", "weeks=500", "weeks=nonsense"]) {
      const response = await getHeatmap(request(`/api/stats/heatmap?${query}`));
      expect(response.status, query).toBe(400);
    }
  });

  it("refuses to read anything when nobody is signed in", async () => {
    authenticated = false;

    expect((await getHeatmap(request("/api/stats/heatmap"))).status).toBe(401);
  });
});

describe("GET /api/stats/muscles", () => {
  it("returns effective sets per region with what put them there", async () => {
    await logSession(catalog.idByIndex[0] as string, [
      { loadKg: "60.00", reps: 5 },
      { loadKg: "60.00", reps: 5 },
    ]);

    const response = await getMuscles(request("/api/stats/muscles?days=14"));
    const body = (await response.json()) as {
      days: number;
      load: Record<string, number>;
      contributors: Record<string, { exerciseName: string; sets: number }[]>;
    };

    expect(response.status).toBe(200);
    expect(body.days).toBe(14);

    const [region, sets] = Object.entries(body.load)[0] ?? [];
    expect(sets).toBe(2);
    expect(body.contributors[region as string]?.[0]?.exerciseName).toBeTruthy();
  });

  it("refuses a window outside the range the map means anything over", async () => {
    for (const query of ["days=0", "days=400", "days=nonsense"]) {
      const response = await getMuscles(request(`/api/stats/muscles?${query}`));
      expect(response.status, query).toBe(400);
    }
  });

  it("refuses to read anything when nobody is signed in", async () => {
    authenticated = false;

    expect((await getMuscles(request("/api/stats/muscles"))).status).toBe(401);
  });
});

describe("GET /api/stats/exercises", () => {
  it("lists only what this user has trained", async () => {
    await logSession(catalog.idByIndex[0] as string, [{ loadKg: "60.00", reps: 5 }]);

    const response = await getExercises(
      new Request("http://localhost/api/stats/exercises"),
    );
    const body = (await response.json()) as { exercises: { id: string }[] };

    expect(response.status).toBe(200);
    expect(body.exercises.map((row) => row.id)).toEqual([catalog.idByIndex[0]]);
  });

  it("refuses to read anything when nobody is signed in", async () => {
    authenticated = false;

    expect(
      (await getExercises(new Request("http://localhost/api/stats/exercises"))).status,
    ).toBe(401);
  });
});

describe("GET /api/stats/exercise/:exerciseId/e1rm", () => {
  const context = (exerciseId: string) => ({ params: Promise.resolve({ exerciseId }) });

  it("returns the estimate series the progression engine would compute", async () => {
    const exerciseId = catalog.idByIndex[0] as string;
    await logSession(exerciseId, [{ loadKg: "100.00", reps: 5 }]);

    const response = await getSeries(
      request(`/api/stats/exercise/${exerciseId}/e1rm`),
      context(exerciseId),
    );
    const body = (await response.json()) as {
      metric: string;
      points: { value: number; record: boolean }[];
    };

    expect(response.status).toBe(200);
    expect(body.metric).toBe("e1rm");
    expect(body.points).toHaveLength(1);
    // Epley on 100 kg × 5, in kilograms: the endpoint has no opinion on units.
    expect(body.points[0]?.value).toBeCloseTo(116.7, 1);
    expect(body.points[0]?.record).toBe(true);
  });

  it("answers an exercise with no history with an empty series, not an error", async () => {
    const exerciseId = catalog.idByIndex[1] as string;

    const response = await getSeries(
      request(`/api/stats/exercise/${exerciseId}/e1rm`),
      context(exerciseId),
    );

    expect(response.status).toBe(200);
    expect(((await response.json()) as { points: unknown[] }).points).toEqual([]);
  });

  it("refuses an id that is not one", async () => {
    const response = await getSeries(
      request("/api/stats/exercise/not-a-uuid/e1rm"),
      context("not-a-uuid"),
    );

    expect(response.status).toBe(400);
  });

  it("refuses to read anything when nobody is signed in", async () => {
    authenticated = false;
    const exerciseId = catalog.idByIndex[0] as string;

    const response = await getSeries(
      request(`/api/stats/exercise/${exerciseId}/e1rm`),
      context(exerciseId),
    );

    expect(response.status).toBe(401);
  });
});

describe("GET /api/stats/records", () => {
  type RecordsBody = {
    limit: number;
    weeks: number;
    since: string;
    inWindow: number;
    bests: { exerciseId: string; category: string }[];
    records: { exerciseId: string; category: string }[];
  };

  it("returns the timeline, the count for the grid's window and one best per lift", async () => {
    await holdRecords(signedInUser.id, 0);
    await holdRecords(signedInUser.id, 1);

    const response = await getRecords(request("/api/stats/records"));
    const body = (await response.json()) as RecordsBody;

    expect(response.status).toBe(200);
    expect(Object.keys(body).sort()).toEqual([
      "bests",
      "inWindow",
      "limit",
      "records",
      "since",
      "weeks",
    ]);
    expect(body.limit).toBe(50);
    expect(body.weeks).toBe(26);

    // Yesterday's records all fall inside the default window and under the
    // timeline's limit, so the count and the list name the same rows.
    expect(body.records.length).toBeGreaterThan(2);
    expect(body.inWindow).toBe(body.records.length);
    expect(body.bests.map((best) => best.exerciseId).sort()).toEqual(
      [catalog.idByIndex[0] as string, catalog.idByIndex[1] as string].sort(),
    );
  });

  it("opens its window on the day the activity grid opens on", async () => {
    for (const weeks of [4, 26, 104]) {
      const records = (await (
        await getRecords(request(`/api/stats/records?weeks=${String(weeks)}`))
      ).json()) as RecordsBody;
      const heatmap = (await (
        await getHeatmap(request(`/api/stats/heatmap?weeks=${String(weeks)}`))
      ).json()) as { since: string };

      expect(records.weeks, String(weeks)).toBe(weeks);
      expect(records.since, String(weeks)).toBe(heatmap.since);
    }
  });

  it("refuses a limit or a window outside what the screens draw", async () => {
    for (const query of [
      "weeks=0",
      "weeks=105",
      "weeks=nonsense",
      "limit=0",
      "limit=201",
    ]) {
      const response = await getRecords(request(`/api/stats/records?${query}`));
      expect(response.status, query).toBe(400);
    }
  });

  it("leaves another lifter's records out of the list, the count and the bests", async () => {
    const stranger = uuidv7();
    await db
      .insert(users)
      .values({ id: stranger, username: "stats-routes-2", displayName: "Other" });
    await holdRecords(stranger, 0);

    const body = (await (
      await getRecords(request("/api/stats/records"))
    ).json()) as RecordsBody;

    expect(body.records).toEqual([]);
    expect(body.inWindow).toBe(0);
    expect(body.bests).toEqual([]);
  });

  it("refuses to read anything when nobody is signed in", async () => {
    authenticated = false;

    expect((await getRecords(request("/api/stats/records"))).status).toBe(401);
  });
});

describe("GET /api/stats/bodyweight", () => {
  type Series = {
    entries: { measuredOn: string; weightKg: number }[];
    latest: { measuredOn: string; weightKg: number } | null;
  };

  /** Weigh-ins as the check-in applier writes them: a plain date and text kg. */
  const weighIn = (rows: [string, string][]) =>
    db.insert(bodyweightEntries).values(
      rows.map(([measuredOn, weightKg]) => ({
        userId: signedInUser.id,
        measuredOn,
        weightKg,
      })),
    );

  it("returns the series oldest first, in numbers, with the newest carried", async () => {
    await weighIn([
      ["2026-09-08", "81.20"],
      ["2026-09-01", "83.00"],
      ["2026-09-15", "80.50"],
    ]);

    const response = await getBodyweight(
      new Request("http://localhost/api/stats/bodyweight"),
    );
    const body = (await response.json()) as Series;

    expect(response.status).toBe(200);
    expect(body.entries.map((entry) => entry.measuredOn)).toEqual([
      "2026-09-01",
      "2026-09-08",
      "2026-09-15",
    ]);
    // `numeric` reaches the driver as text; a string here collapses the line.
    expect(typeof body.entries[0]?.weightKg).toBe("number");
    expect(body.entries[0]?.weightKg).toBeCloseTo(83, 2);
    expect(body.latest).toEqual({ measuredOn: "2026-09-15", weightKg: 80.5 });
  });

  it("answers a user who has never weighed in with an empty series", async () => {
    const response = await getBodyweight(
      new Request("http://localhost/api/stats/bodyweight"),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ entries: [], latest: null });
  });

  it("caps the series at its recent end", async () => {
    const rows: [string, string][] = [
      ["2026-09-01", "83.00"],
      ["2026-09-08", "81.20"],
      ["2026-09-15", "80.50"],
    ];
    await weighIn(rows);

    // A year of daily weigh-ins is the most the chart draws; a history this
    // short is under it, so the route drops nothing.
    expect(MAX_BODYWEIGHT_POINTS).toBe(365);
    const body = (await (
      await getBodyweight(new Request("http://localhost/api/stats/bodyweight"))
    ).json()) as Series;
    expect(body.entries.map((entry) => entry.measuredOn)).toEqual(
      rows.map(([measuredOn]) => measuredOn),
    );

    // What the cap has to do is drop the OLDEST readings and keep the order,
    // which a small limit proves without inserting a year of rows.
    const capped = await readBodyweightSeries(signedInUser.id, 2);

    expect(capped).toHaveLength(2);
    expect(capped.map((entry) => entry.measuredOn)).toEqual([
      "2026-09-08",
      "2026-09-15",
    ]);
  });

  it("refuses to read anything when nobody is signed in", async () => {
    authenticated = false;

    expect(
      (await getBodyweight(new Request("http://localhost/api/stats/bodyweight")))
        .status,
    ).toBe(401);
  });
});
