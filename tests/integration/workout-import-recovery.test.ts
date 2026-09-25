import { readFileSync } from "node:fs";

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  exerciseAliases,
  exerciseNameMappings,
  importRuns,
  users,
  workoutImportRecords,
  workoutSessions,
} from "@/server/db/schema";
import {
  countsBalance,
  workoutImportRunPageSchema,
  type WorkoutImportFilter,
} from "@/lib/imports/contract";
import { createCustomExercise } from "@/server/repositories/exercises";
import {
  deleteWorkoutImport,
  listWorkoutImports,
  readWorkoutImport,
  resolveMapping,
  startWorkoutImport,
} from "@/server/services/workout-import";
import { resetCatalog, seedCatalog } from "../fixtures/exercise-catalog";
import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * Finding an import again, and answering it safely once found.
 *
 * Discovery is how an import left waiting on a name is resumed: the list is
 * the owner's own runs, newest first, paged by an opaque cursor so an old run
 * that still waits stays reachable however many uploads came after it.
 *
 * The concurrency cases hold the run row from a separate connection, start
 * the competing mutations, wait until Postgres reports each of them blocked on
 * a lock, and only then let go. That fixes which one reaches the run first
 * without relying on timing, and it is real concurrent transactions on the
 * test database rather than calls made one after another.
 */

const COMMA = readFileSync("tests/fixtures/strong-comma.csv", "utf8");
const CHICAGO = "America/Chicago";

const EXACT_NAME = "Bench Variation 00";
const ALIASED_NAME = "Air Squat Variation 18";
const UNKNOWN_NAME = "Cable Woodchopper Pro";

/** One workout that needs two names nothing in the library answers to. */
const TWO_UNKNOWN = [
  "Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE",
  "2026-08-10 07:00:00,Mystery Day,30m,Mystery Lift Alpha,1,100,5,,,,,",
  "2026-08-10 07:00:00,Mystery Day,30m,Mystery Lift Beta,1,50,10,,,,,",
  "",
].join("\n");

let userId: string;
let otherId: string;
let exactId: string;
let aliasedId: string;

async function seedUser(username: string): Promise<string> {
  const id = uuidv7();
  await db.insert(users).values({ id, username, displayName: "Lifter" });
  return id;
}

beforeEach(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  const catalog = await seedCatalog();

  userId = await seedUser("import-recovery-1");
  otherId = await seedUser("import-recovery-2");

  const created = await createCustomExercise({
    name: EXACT_NAME,
    modality: "strength",
    muscleSlugs: ["chest"],
    equipmentSlugs: ["barbell"],
    createdBy: userId,
  });
  if (!created.ok) throw new Error("the exact-name fixture exercise was refused");
  exactId = created.id;

  aliasedId = catalog.idByIndex[0] as string;
  await db.insert(exerciseAliases).values({
    id: uuidv7(),
    exerciseId: aliasedId,
    alias: ALIASED_NAME,
    normalizedAlias: "air-squat-variation-18",
    source: "fixture",
  });
});

afterAll(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  await pool.end();
});

async function upload(owner: string, text = COMMA): Promise<string> {
  const outcome = await startWorkoutImport(owner, {
    fileName: "strong.csv",
    text,
    unit: "lb",
    timeZone: CHICAGO,
  });

  if (!outcome.ok) throw new Error(`the import was refused: ${outcome.reason}`);
  return outcome.runId;
}

/**
 * A run written straight to the tables: one record, pending or reported.
 *
 * Twenty-odd uploads would each need a distinct file; what paging is about is
 * the run rows and whether a pending record exists, so that is all this writes.
 * The run is `completed` either way, as a real upload leaves it.
 */
async function seedRun(
  owner: string,
  startedAt: Date,
  pending: boolean,
): Promise<string> {
  const id = uuidv7();

  await db.insert(importRuns).values({
    id,
    userId: owner,
    sourceName: "strong",
    fileHash: `seed-${id}`,
    kind: "workout_history",
    status: "completed",
    startedAt,
    completedAt: startedAt,
    rowsSeen: 1,
    rowsFailed: pending ? 0 : 1,
    report: { fileName: `seed-${id}.csv`, timeZone: CHICAGO },
  });

  await db.insert(workoutImportRecords).values({
    id: uuidv7(),
    importRunId: id,
    rowNumber: 2,
    rawData: { cells: { Notes: "private note" } },
    status: pending ? "pending_mapping" : "failed",
    exerciseNameRaw: pending ? UNKNOWN_NAME : null,
    error: pending ? null : "This row names no exercise.",
  });

  return id;
}

async function listAll(owner: string, filter: WorkoutImportFilter): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;

  for (let page = 0; page < 20; page += 1) {
    const page = await pageOf(owner, filter, cursor);

    ids.push(...page.runs.map((run) => run.id));
    cursor = page.nextCursor;
    if (cursor === null) return ids;
  }

  throw new Error("the cursor never reached the end");
}

/**
 * One page, parsed with the wire schema the client uses, so a field the list
 * stops sending — or starts sending with the wrong shape — fails here.
 */
async function pageOf(
  owner: string,
  filter: WorkoutImportFilter,
  cursor: string | null = null,
) {
  const outcome = await listWorkoutImports(owner, {
    filter,
    ...(cursor === null ? {} : { cursor }),
  });
  if (!outcome.ok) throw new Error(`the page was refused: ${outcome.reason}`);
  return workoutImportRunPageSchema.parse(JSON.parse(JSON.stringify(outcome.page)));
}

const firstPage = (owner: string, filter: WorkoutImportFilter) => pageOf(owner, filter);

async function sessionsOf(owner: string) {
  return db
    .select({
      id: workoutSessions.id,
      title: workoutSessions.dayNameSnapshot,
      importRunId: workoutSessions.importRunId,
    })
    .from(workoutSessions)
    .where(eq(workoutSessions.userId, owner));
}

/**
 * Holds the run row locked from its own connection while `body` starts the
 * competing mutations, then releases it.
 *
 * `waitForWaiters(n)` returns once Postgres reports `n` other backends of this
 * database blocked on a lock while running one of the statements a run
 * mutation issues, which is how the test knows each mutation has reached the
 * point where it waits before starting the next one. The poll excludes its own
 * connection, and a stray waiter elsewhere in the database is not counted.
 */
async function holdingRun<T>(
  runId: string,
  body: (waitForWaiters: (count: number) => Promise<void>) => Promise<T>,
): Promise<T> {
  const holder = await pool.connect();

  const waitForWaiters = async (count: number): Promise<void> => {
    const deadline = Date.now() + 10_000;

    while (Date.now() < deadline) {
      const result = await pool.query<{ waiting: number }>(
        `select count(*)::int as waiting from pg_stat_activity
          where datname = current_database()
            and pid <> pg_backend_pid()
            and wait_event_type = 'Lock'
            and query ~ '"(import_runs|workout_sessions|exercise_name_mappings|personal_records)"'`,
      );
      if ((result.rows[0]?.waiting ?? 0) >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    throw new Error(`fewer than ${String(count)} transactions ever waited on a lock`);
  };

  try {
    await holder.query("begin");
    await holder.query("select id from import_runs where id = $1 for update", [runId]);

    try {
      return await body(waitForWaiters);
    } finally {
      await holder.query("commit");
    }
  } finally {
    holder.release();
  }
}

describe("discovering imports", () => {
  it("lists only the signed-in owner's pending and recent runs", async () => {
    const mine = await upload(userId);
    const mineDone = await seedRun(userId, new Date("2026-09-01T10:00:00Z"), false);
    const theirs = await upload(otherId);
    const theirsDone = await seedRun(otherId, new Date("2026-09-01T10:00:00Z"), false);

    expect(await listAll(userId, "pending")).toEqual([mine]);
    expect(new Set(await listAll(userId, "recent"))).toEqual(new Set([mine, mineDone]));
    expect(await listAll(otherId, "pending")).toEqual([theirs]);
    expect(new Set(await listAll(otherId, "recent"))).toEqual(
      new Set([theirs, theirsDone]),
    );
  });

  it("keeps a completed run with unresolved rows under pending", async () => {
    const runId = await upload(userId);

    const [row] = await db
      .select({ status: importRuns.status })
      .from(importRuns)
      .where(eq(importRuns.id, runId));
    expect(row?.status).toBe("completed");

    const pending = await firstPage(userId, "pending");
    expect(pending.runs.map((run) => run.id)).toEqual([runId]);
    expect(pending.runs[0]?.counts.pending).toBeGreaterThan(0);

    await resolveMapping(userId, runId, {
      sourceName: UNKNOWN_NAME,
      exerciseId: exactId,
    });

    expect((await firstPage(userId, "pending")).runs).toEqual([]);
    expect((await firstPage(userId, "recent")).runs.map((run) => run.id)).toEqual([
      runId,
    ]);
  });

  it("summarises a run with its counts and workouts and nothing it was read from", async () => {
    const runId = await upload(userId);
    const detail = await readWorkoutImport(userId, runId);
    if (detail === null) throw new Error("the run could not be read");

    const [summary] = (await firstPage(userId, "recent")).runs;

    expect(summary).toEqual({
      id: runId,
      fileName: "strong.csv",
      startedAt: detail.startedAt,
      status: "completed",
      counts: detail.counts,
      workouts: detail.sessions.length,
      sets: detail.sessions.reduce((total, session) => total + session.setCount, 0),
    });
    expect(summary?.workouts).toBe(2);
    expect(countsBalance(summary!.counts)).toBe(true);
  });

  it("keeps older pending runs reachable across pages, ties included", async () => {
    // Five instants, five runs at each: every page boundary falls inside a tie,
    // which is where an offset or a timestamp-only cursor loses or repeats rows.
    const expected: { id: string; startedAt: number }[] = [];
    for (let instant = 0; instant < 5; instant += 1) {
      const startedAt = new Date(Date.UTC(2026, 6, 1 + instant, 9, 0, 0, 123));
      for (let copy = 0; copy < 5; copy += 1) {
        expected.push({
          id: await seedRun(userId, startedAt, true),
          startedAt: startedAt.getTime(),
        });
      }
    }
    // Interleaved noise the pending walk must skip: finished runs and runs of
    // another owner at the same instants.
    for (let instant = 0; instant < 5; instant += 1) {
      const startedAt = new Date(Date.UTC(2026, 6, 1 + instant, 9, 0, 0, 123));
      await seedRun(userId, startedAt, false);
      await seedRun(otherId, startedAt, true);
    }

    const order = [...expected]
      .sort((left, right) =>
        left.startedAt === right.startedAt
          ? right.id.localeCompare(left.id)
          : right.startedAt - left.startedAt,
      )
      .map((row) => row.id);

    const first = await firstPage(userId, "pending");
    expect(first.runs).toHaveLength(20);
    expect(first.nextCursor).not.toBeNull();

    const walked = await listAll(userId, "pending");
    expect(walked).toEqual(order);
    expect(new Set(walked).size).toBe(25);
    // The oldest pending run is the last one reached, not a row lost past page 1.
    expect(walked.at(-1)).toBe(order.at(-1));

    expect(await listAll(userId, "recent")).toHaveLength(30);
  });

  it("pages through runs a microsecond apart without skipping or repeating one", async () => {
    // `started_at` holds microseconds, and a JavaScript Date only milliseconds.
    // A cursor that went through one would place the boundary at .123000 and
    // lose every run after it in the same millisecond, so the neighbours here
    // are written as raw timestamptz text and a page ends inside their tie.
    const instants = [
      ...Array.from(
        { length: 18 },
        (_, minute) => `2026-07-02T09:${String(minute).padStart(2, "0")}:00.000000Z`,
      ),
      "2026-07-01T09:00:00.124000Z",
      "2026-07-01T09:00:00.123457Z",
      "2026-07-01T09:00:00.123457Z",
      "2026-07-01T09:00:00.123456Z",
      "2026-07-01T09:00:00.123456Z",
      "2026-07-01T09:00:00.123455Z",
      "2026-07-01T09:00:00.123455Z",
      "2026-07-01T09:00:00.122999Z",
    ];

    const seeded: { id: string; startedAt: string }[] = [];
    for (const startedAt of instants) {
      const id = await seedRun(userId, new Date(startedAt), true);
      await db.execute(
        sql`update import_runs set started_at = ${startedAt}::timestamptz where id = ${id}`,
      );
      seeded.push({ id, startedAt });
    }

    const order = [...seeded]
      .sort((left, right) =>
        left.startedAt === right.startedAt
          ? right.id.localeCompare(left.id)
          : right.startedAt.localeCompare(left.startedAt),
      )
      .map((row) => row.id);

    // The first page ends on the newer of the two .123457 runs, so the cursor
    // sits inside the tie and inside the millisecond at once.
    const first = await firstPage(userId, "pending");
    const boundary = seeded.find((row) => row.id === first.runs.at(-1)?.id);
    expect(boundary?.startedAt).toBe("2026-07-01T09:00:00.123457Z");
    expect(order.indexOf(boundary!.id)).toBe(19);

    const walked = await listAll(userId, "pending");
    expect(walked).toEqual(order);
    expect(new Set(walked).size).toBe(instants.length);
  });

  it("refuses a malformed, tampered, foreign or cross-filter cursor", async () => {
    for (let index = 0; index < 21; index += 1) {
      await seedRun(userId, new Date(Date.UTC(2026, 6, 1, 9, index)), true);
      await seedRun(otherId, new Date(Date.UTC(2026, 6, 1, 9, index)), true);
    }

    const mine = (await firstPage(userId, "pending")).nextCursor;
    const theirs = (await firstPage(otherId, "pending")).nextCursor;
    if (mine === null || theirs === null) throw new Error("no second page");

    const [body = "", signature = ""] = mine.split(".");
    const flipped = `${body.slice(0, -2)}${body.at(-2) === "A" ? "B" : "A"}${body.at(-1) ?? ""}`;
    const refused = [
      "not-a-cursor",
      "",
      "x".repeat(4096),
      `${flipped}.${signature}`,
      `${body}.${signature.slice(0, -1)}`,
      `${Buffer.from('{"f":"pending","t":"2026-07-01T09:00:00.000000Z","i":"not-a-uuid"}').toString("base64url")}.${signature}`,
      theirs,
    ];

    for (const cursor of refused) {
      expect(await listWorkoutImports(userId, { filter: "pending", cursor })).toEqual({
        ok: false,
        reason: "invalid_cursor",
      });
    }

    expect(
      await listWorkoutImports(userId, { filter: "recent", cursor: mine }),
    ).toEqual({
      ok: false,
      reason: "invalid_cursor",
    });
    expect(
      (await listWorkoutImports(userId, { filter: "pending", cursor: mine })).ok,
    ).toBe(true);
  });
});

describe("looking a run up directly", () => {
  it("answers a foreign, a missing and a malformed run the same way", async () => {
    const theirs = await upload(otherId);
    const decision = { sourceName: UNKNOWN_NAME, exerciseId: exactId };

    for (const runId of [theirs, uuidv7(), "not-a-uuid", "1' or '1'='1"]) {
      expect(await readWorkoutImport(userId, runId)).toBeNull();
      expect(await resolveMapping(userId, runId, decision)).toEqual({
        ok: false,
        reason: "not_found",
      });
      expect(await deleteWorkoutImport(userId, runId)).toEqual({
        ok: false,
        reason: "not_found",
      });
    }

    // The other user's run is untouched by any of it.
    expect((await readWorkoutImport(otherId, theirs))?.counts.pending).toBeGreaterThan(
      0,
    );
  });
});

describe("answering a name while something else touches the run", () => {
  it("writes the waiting workout once however often the answer is replayed", async () => {
    const runId = await upload(userId);
    const decision = { sourceName: UNKNOWN_NAME, exerciseId: exactId };

    await resolveMapping(userId, runId, decision);
    await resolveMapping(userId, runId, decision);

    const pushDays = (await sessionsOf(userId)).filter(
      (row) => row.title === "Push Day",
    );
    expect(pushDays).toHaveLength(1);
  });

  it("writes the waiting workout once when the same answer arrives twice at once", async () => {
    const runId = await upload(userId);
    const decision = { sourceName: UNKNOWN_NAME, exerciseId: exactId };

    const [first, second] = await holdingRun(runId, async (waitForWaiters) => {
      const one = resolveMapping(userId, runId, decision);
      await waitForWaiters(1);
      const two = resolveMapping(userId, runId, decision);
      await waitForWaiters(2);
      return [one, two] as const;
    }).then((pair) => Promise.all(pair));

    expect(first.ok && second.ok).toBe(true);
    const pushDays = (await sessionsOf(userId)).filter(
      (row) => row.title === "Push Day",
    );
    expect(pushDays).toHaveLength(1);

    const run = await readWorkoutImport(userId, runId);
    expect(run?.counts.pending).toBe(0);
    expect(countsBalance(run!.counts)).toBe(true);
  });

  it("writes a workout waiting on two names once both are answered at once", async () => {
    const runId = await upload(userId, TWO_UNKNOWN);

    const outcomes = await holdingRun(runId, async (waitForWaiters) => {
      const alpha = resolveMapping(userId, runId, {
        sourceName: "Mystery Lift Alpha",
        exerciseId: exactId,
      });
      await waitForWaiters(1);
      const beta = resolveMapping(userId, runId, {
        sourceName: "Mystery Lift Beta",
        exerciseId: aliasedId,
      });
      await waitForWaiters(2);
      return [alpha, beta] as const;
    }).then((pair) => Promise.all(pair));

    expect(outcomes.every((outcome) => outcome.ok)).toBe(true);

    const mystery = (await sessionsOf(userId)).filter(
      (row) => row.title === "Mystery Day",
    );
    expect(mystery).toHaveLength(1);

    const run = await readWorkoutImport(userId, runId);
    expect(run?.counts).toMatchObject({ imported: 2, pending: 0 });
    expect(countsBalance(run!.counts)).toBe(true);
  });

  it("lets a mapping that reached the run first finish, then deletes all of it", async () => {
    const runId = await upload(userId);

    const [mapping, deletion] = await holdingRun(runId, async (waitForWaiters) => {
      const mapped = resolveMapping(userId, runId, {
        sourceName: UNKNOWN_NAME,
        exerciseId: exactId,
      });
      await waitForWaiters(1);
      const deleted = deleteWorkoutImport(userId, runId);
      await waitForWaiters(2);
      return [mapped, deleted] as const;
    }).then((pair) => Promise.all(pair));

    expect(mapping.ok).toBe(true);
    if (mapping.ok) {
      expect(mapping.run.counts.pending).toBe(0);
      expect(countsBalance(mapping.run.counts)).toBe(true);
    }
    expect(deletion).toEqual({ ok: true });

    // Nothing the run wrote survives it, attributed or not.
    expect(await sessionsOf(userId)).toEqual([]);
    expect(
      await db
        .select({ id: workoutImportRecords.id })
        .from(workoutImportRecords)
        .where(eq(workoutImportRecords.importRunId, runId)),
    ).toEqual([]);
    expect(await readWorkoutImport(userId, runId)).toBeNull();
  });

  it("answers a mapping not-found when the deletion reached the run first", async () => {
    const runId = await upload(userId);

    const [deletion, mapping] = await holdingRun(runId, async (waitForWaiters) => {
      const deleted = deleteWorkoutImport(userId, runId);
      await waitForWaiters(1);
      const mapped = resolveMapping(userId, runId, {
        sourceName: UNKNOWN_NAME,
        exerciseId: exactId,
      });
      await waitForWaiters(2);
      return [deleted, mapped] as const;
    }).then((pair) => Promise.all(pair));

    expect(deletion).toEqual({ ok: true });
    expect(mapping).toEqual({ ok: false, reason: "not_found" });

    expect(
      await db
        .select({ id: workoutSessions.id })
        .from(workoutSessions)
        .where(
          and(eq(workoutSessions.userId, userId), isNull(workoutSessions.importRunId)),
        ),
    ).toEqual([]);
    expect(await sessionsOf(userId)).toEqual([]);
    // A refused answer is not remembered either: nothing of it was applied.
    expect(
      await db
        .select({ name: exerciseNameMappings.sourceName })
        .from(exerciseNameMappings)
        .where(eq(exerciseNameMappings.userId, userId)),
    ).toEqual([]);
  });
});
