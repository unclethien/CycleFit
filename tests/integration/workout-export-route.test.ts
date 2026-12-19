import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { exerciseLogs, setLogs, users, workoutSessions } from "@/server/db/schema";
import { apiError } from "@/server/http/request";
import { resetRateLimits } from "@/server/http/rate-limit";
import { parseCsv } from "@/server/imports/csv";
import type * as SessionHistory from "@/server/repositories/session-history";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * The workout history download at the HTTP boundary, against real Postgres.
 *
 * What it promises: the caller's finished and abandoned workouts, one row per
 * set they performed, and nothing of anyone else's; the whole history rather
 * than the first page of it; and a failed read is an error, never a file that
 * looks complete. The body is read back with the app's own CSV reader. Only
 * the auth guard is mocked, and the export read can be made to fail.
 */

const signedInUser = { id: "", displayName: "Lifter", isAdmin: false };
let authenticated = true;
let failExportRead = false;

vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () =>
    Promise.resolve(
      authenticated
        ? { ok: true, user: signedInUser }
        : { ok: false, response: apiError("unauthorized", "Sign in required.") },
    ),
}));

vi.mock("@/server/repositories/session-history", async (importOriginal) => {
  const actual = await importOriginal<typeof SessionHistory>();
  return {
    ...actual,
    listExportedSets: (userId: string) =>
      failExportRead
        ? Promise.reject(new Error("connection terminated unexpectedly"))
        : actual.listExportedSets(userId),
  };
});

const { GET: getExport } = await import("@/app/api/settings/export/workouts/route");

let catalog: SeededCatalog;
let otherUserId: string;

type SetInput = {
  setNumber: number;
  completed?: boolean;
  side?: "both" | "left" | "right";
  isWarmup?: boolean;
  loadKg?: string | null;
  entryUnit?: "kg" | "lb" | null;
  reps?: number | null;
  rir?: number | null;
  assistedLoadKg?: string | null;
  addedLoadKg?: string | null;
  durationSeconds?: number | null;
};

type ExerciseInput = {
  exerciseIndex: number;
  name: string;
  position: number;
  notes?: string | null;
  /** The type the log recorded. Strength unless a case says otherwise. */
  modality?: "strength" | "isometric";
  sets: SetInput[];
};

/**
 * One workout with its exercises and sets, written straight to the tables.
 *
 * The insert triggers capture the day's and the exercise's names from the rows
 * they point at, so the names a case needs are written over the snapshots
 * afterwards: what the export must read is the snapshot, whatever wrote it.
 */
async function logWorkout(input: {
  userId?: string;
  status?: "completed" | "abandoned" | "active";
  startedAt: string;
  timezone?: string | null;
  dayName?: string | null;
  notes?: string | null;
  exercises: ExerciseInput[];
}): Promise<string> {
  const sessionId = uuidv7();
  const startedAt = new Date(input.startedAt);
  const status = input.status ?? "completed";

  await db.insert(workoutSessions).values({
    id: sessionId,
    userId: input.userId ?? signedInUser.id,
    status,
    startedAt,
    completedAt: status === "active" ? null : startedAt,
    timezone: input.timezone === undefined ? "America/Chicago" : input.timezone,
    notes: input.notes ?? null,
  });
  if (input.dayName !== undefined) {
    await db
      .update(workoutSessions)
      .set({ dayNameSnapshot: input.dayName, dayNameSnapshotCaptured: true })
      .where(eq(workoutSessions.id, sessionId));
  }

  for (const exercise of input.exercises) {
    const logId = uuidv7();
    await db.insert(exerciseLogs).values({
      id: logId,
      sessionId,
      exerciseId: catalog.idByIndex[exercise.exerciseIndex] as string,
      position: exercise.position,
      notes: exercise.notes ?? null,
      exerciseNameSnapshot: exercise.name,
      exerciseSlugSnapshot: `fixture-${String(exercise.exerciseIndex)}`,
      exerciseModalitySnapshot: exercise.modality ?? "strength",
      exerciseLateralitySnapshot: "bilateral",
    });
    await db
      .update(exerciseLogs)
      .set({ exerciseNameSnapshot: exercise.name })
      .where(eq(exerciseLogs.id, logId));
    if (exercise.sets.length === 0) continue;
    await db.insert(setLogs).values(
      exercise.sets.map((set) => ({
        id: uuidv7(),
        exerciseLogId: logId,
        setNumber: set.setNumber,
        completed: set.completed ?? true,
        side: set.side ?? "both",
        isWarmup: set.isWarmup ?? false,
        loadKg: set.loadKg === undefined ? "60.00" : set.loadKg,
        entryUnit: set.entryUnit === undefined ? "kg" : set.entryUnit,
        reps: set.reps === undefined ? 5 : set.reps,
        rir: set.rir ?? null,
        effortScale: set.rir == null ? null : ("rir" as const),
        assistedLoadKg: set.assistedLoadKg ?? null,
        addedLoadKg: set.addedLoadKg ?? null,
        durationSeconds: set.durationSeconds ?? null,
        completedAt: set.completed === false ? null : startedAt,
      })),
    );
  }

  return sessionId;
}

/** The file as records keyed by column name, header removed. */
async function readExport(response: Response): Promise<Record<string, string>[]> {
  const table = parseCsv(await response.text());
  const [header, ...records] = table.rows;
  if (header === undefined) throw new Error("the export has no header row");
  return records.map((record) =>
    Object.fromEntries(header.map((name, index) => [name, record[index] ?? ""])),
  );
}

beforeEach(async () => {
  authenticated = true;
  failExportRead = false;
  resetRateLimits();
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  signedInUser.id = uuidv7();
  otherUserId = uuidv7();
  await db.insert(users).values([
    { id: signedInUser.id, username: "export-route-1", displayName: "Lifter" },
    { id: otherUserId, username: "export-route-2", displayName: "Other Lifter" },
  ]);
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

describe("GET /api/settings/export/workouts", () => {
  it("answers a dated CSV attachment that is never cached", async () => {
    await logWorkout({
      startedAt: "2026-11-03T23:30:00Z",
      exercises: [
        { exerciseIndex: 0, name: "Back Squat", position: 1, sets: [{ setNumber: 1 }] },
      ],
    });

    const response = await getExport();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="cyclefit-workouts-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
  });

  it("writes one row per performed set, read in the workout's own time zone", async () => {
    await logWorkout({
      // 23:30 UTC on the 3rd is 17:30 on the 3rd in Chicago, and already the
      // 4th in Berlin: the row must carry the zone the workout happened in.
      startedAt: "2026-11-03T23:30:00Z",
      timezone: "America/Chicago",
      dayName: "Push A",
      notes: "Felt strong",
      exercises: [
        {
          exerciseIndex: 0,
          name: "Bench Press",
          position: 1,
          notes: "Paused reps",
          sets: [
            { setNumber: 1, isWarmup: true, loadKg: "20.00", reps: 10 },
            { setNumber: 2, loadKg: "61.23", entryUnit: "lb", reps: 5, rir: 2 },
          ],
        },
        {
          exerciseIndex: 1,
          name: "Assisted Pull-up",
          position: 2,
          sets: [{ setNumber: 1, loadKg: null, assistedLoadKg: "20.00", reps: 8 }],
        },
      ],
    });

    const rows = await readExport(await getExport());

    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      Date: "2026-11-03",
      "Start time": "17:30",
      "Time zone": "America/Chicago",
      Workout: "Push A",
      Status: "Finished",
      Exercise: "Bench Press",
      "Set number": "1",
      "Warm-up": "Yes",
      "Load (kg)": "20",
      Reps: "10",
      "Exercise note": "Paused reps",
      "Workout note": "Felt strong",
    });
    expect(rows[1]).toMatchObject({
      "Set number": "2",
      "Warm-up": "No",
      "Load (kg)": "61.23",
      "Entry unit": "lb",
      "Load (entry unit)": "135",
      Reps: "5",
      Effort: "Right",
      RIR: "2",
    });
    expect(rows[2]).toMatchObject({
      Exercise: "Assisted Pull-up",
      "Load (kg)": "",
      "Assistance (kg)": "20",
      Reps: "8",
      "Exercise note": "",
    });
  });

  it("writes a hold's seconds and its added weight, with no load or reps", async () => {
    await logWorkout({
      startedAt: "2026-11-03T23:30:00Z",
      exercises: [
        {
          exerciseIndex: 2,
          name: "Forearm Plank",
          position: 1,
          modality: "isometric",
          sets: [
            {
              setNumber: 1,
              loadKg: null,
              entryUnit: "kg",
              reps: null,
              addedLoadKg: "10.00",
              durationSeconds: 45,
            },
            {
              setNumber: 2,
              loadKg: null,
              entryUnit: null,
              reps: null,
              durationSeconds: 50,
            },
          ],
        },
      ],
    });

    const rows = await readExport(await getExport());

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      Exercise: "Forearm Plank",
      "Load (kg)": "",
      "Load (entry unit)": "",
      "Added load (kg)": "10",
      Reps: "",
      "Duration (seconds)": "45",
    });
    expect(rows[1]).toMatchObject({
      "Load (kg)": "",
      "Added load (kg)": "",
      Reps: "",
      "Duration (seconds)": "50",
    });
  });

  it("orders rows by workout, exercise position, set number and side", async () => {
    await logWorkout({
      startedAt: "2026-11-05T15:00:00Z",
      dayName: "Later",
      exercises: [
        {
          exerciseIndex: 2,
          name: "Split Squat",
          position: 1,
          sets: [
            { setNumber: 2, side: "right" },
            { setNumber: 1, side: "right" },
            { setNumber: 1, side: "left" },
            { setNumber: 2, side: "left" },
          ],
        },
      ],
    });
    await logWorkout({
      startedAt: "2026-11-01T15:00:00Z",
      dayName: "Earlier",
      exercises: [
        { exerciseIndex: 4, name: "Second", position: 2, sets: [{ setNumber: 1 }] },
        { exerciseIndex: 3, name: "First", position: 1, sets: [{ setNumber: 1 }] },
      ],
    });

    const rows = await readExport(await getExport());

    expect(
      rows.map((row) => [row.Workout, row.Exercise, row["Set number"], row.Side]),
    ).toEqual([
      ["Earlier", "First", "1", "Both"],
      ["Earlier", "Second", "1", "Both"],
      ["Later", "Split Squat", "1", "Left"],
      ["Later", "Split Squat", "1", "Right"],
      ["Later", "Split Squat", "2", "Left"],
      ["Later", "Split Squat", "2", "Right"],
    ]);
  });

  it("gives each user only their own rows", async () => {
    await logWorkout({
      startedAt: "2026-11-01T15:00:00Z",
      exercises: [
        { exerciseIndex: 0, name: "Mine", position: 1, sets: [{ setNumber: 1 }] },
      ],
    });
    await logWorkout({
      userId: otherUserId,
      startedAt: "2026-11-02T15:00:00Z",
      exercises: [
        {
          exerciseIndex: 1,
          name: "Theirs",
          position: 1,
          sets: [{ setNumber: 1 }, { setNumber: 2 }],
        },
      ],
    });

    const mine = await readExport(await getExport());
    expect(mine.map((row) => row.Exercise)).toEqual(["Mine"]);

    signedInUser.id = otherUserId;
    const theirs = await readExport(await getExport());
    expect(theirs.map((row) => row.Exercise)).toEqual(["Theirs", "Theirs"]);
  });

  it("includes every workout of a history longer than one history page", async () => {
    const total = 63;
    for (let index = 0; index < total; index += 1) {
      await logWorkout({
        startedAt: new Date(Date.UTC(2026, 0, 1 + index, 15)).toISOString(),
        dayName: `Workout ${String(index + 1)}`,
        exercises: [
          { exerciseIndex: 0, name: "Squat", position: 1, sets: [{ setNumber: 1 }] },
        ],
      });
    }

    const rows = await readExport(await getExport());

    expect(rows).toHaveLength(total);
    expect(new Set(rows.map((row) => row.Workout)).size).toBe(total);
  });

  it("leaves out a workout still under way and a planned set that was never performed", async () => {
    await logWorkout({
      status: "abandoned",
      startedAt: "2026-11-01T15:00:00Z",
      dayName: "Cut short",
      exercises: [
        {
          exerciseIndex: 0,
          name: "Deadlift",
          position: 1,
          sets: [
            { setNumber: 1 },
            { setNumber: 2, completed: false, loadKg: "100.00", reps: null },
          ],
        },
      ],
    });
    await logWorkout({
      status: "active",
      startedAt: "2026-11-02T15:00:00Z",
      dayName: "Under way",
      exercises: [
        { exerciseIndex: 1, name: "Row", position: 1, sets: [{ setNumber: 1 }] },
      ],
    });

    const rows = await readExport(await getExport());

    expect(rows.map((row) => [row.Workout, row.Status, row["Set number"]])).toEqual([
      ["Cut short", "Abandoned", "1"],
    ]);
  });

  it("writes a header and nothing else for a user with no finished workouts", async () => {
    const response = await getExport();
    const table = parseCsv(await response.text());

    expect(response.status).toBe(200);
    expect(table.rows).toHaveLength(1);
    expect(table.rows[0]).toContain("Exercise");
  });

  it("guards a name that starts like a formula, and keeps numbers as numbers", async () => {
    await logWorkout({
      startedAt: "2026-11-01T15:00:00Z",
      dayName: '=HYPERLINK("http://example.test")',
      exercises: [
        {
          exerciseIndex: 0,
          name: "-Cable Fly",
          position: 1,
          notes: "@coach",
          sets: [{ setNumber: 1, loadKg: "12.50", reps: 12 }],
        },
      ],
    });

    const [row] = await readExport(await getExport());

    expect(row?.Workout).toBe('\'=HYPERLINK("http://example.test")');
    expect(row?.Exercise).toBe("'-Cable Fly");
    expect(row?.["Exercise note"]).toBe("'@coach");
    expect(row?.["Load (kg)"]).toBe("12.5");
  });

  it("refuses to read anything when nobody is signed in", async () => {
    authenticated = false;

    const response = await getExport();

    expect(response.status).toBe(401);
    expect(response.headers.get("content-disposition")).toBeNull();
  });

  it("answers a failed read with an error and no file", async () => {
    await logWorkout({
      startedAt: "2026-11-01T15:00:00Z",
      exercises: [
        { exerciseIndex: 0, name: "Squat", position: 1, sets: [{ setNumber: 1 }] },
      ],
    });
    failExportRead = true;
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const response = await getExport();

      expect(response.status).toBe(500);
      expect(response.headers.get("content-disposition")).toBeNull();
      expect(response.headers.get("content-type")).toMatch(/^application\/json/);
      const body = (await response.json()) as { error: { code: string } };
      expect(body.error.code).toBe("internal_error");
    } finally {
      quiet.mockRestore();
    }
  });

  it("limits how often one user can download", async () => {
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 8; attempt += 1) {
      statuses.push((await getExport()).status);
    }

    expect(statuses).toContain(429);
    expect(statuses[0]).toBe(200);

    // Another user has a budget of their own.
    signedInUser.id = otherUserId;
    expect((await getExport()).status).toBe(200);
  });
});
