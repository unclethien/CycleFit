import { createHash } from "node:crypto";

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { eq, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { importRuns, users, workoutImportRecords } from "@/server/db/schema";
import type * as WorkoutImports from "@/server/repositories/workout-imports";
import { createCustomExercise } from "@/server/repositories/exercises";
import { lockOwnerRecords } from "@/server/services/records";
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
 * An upload written in batches of whole workouts.
 *
 * Each batch is a transaction of its own, so the owner's records lock is held
 * for one batch at a time and the run row shows how far the file has got. The
 * cases drive that through the real service and tables: a hook on the
 * repository module runs inside a batch (or between two) and reads what other
 * connections see at that moment, or makes a later step fail.
 */

type Hooks = {
  beforeRunLock: ((call: number) => Promise<void>) | undefined;
  beforeProgress: ((call: number) => Promise<void>) | undefined;
  failRollback: boolean;
};

const hooks = vi.hoisted<Hooks>(() => ({
  beforeRunLock: undefined,
  beforeProgress: undefined,
  failRollback: false,
}));

const calls = { runLock: 0, progress: 0 };

vi.mock("@/server/repositories/workout-imports", async (importOriginal) => {
  const original = await importOriginal<typeof WorkoutImports>();

  return {
    ...original,
    async lockOwnedRun(...args: Parameters<typeof original.lockOwnedRun>) {
      calls.runLock += 1;
      await hooks.beforeRunLock?.(calls.runLock);
      return original.lockOwnedRun(...args);
    },
    async addWorkoutImportProgress(
      ...args: Parameters<typeof original.addWorkoutImportProgress>
    ) {
      calls.progress += 1;
      await hooks.beforeProgress?.(calls.progress);
      return original.addWorkoutImportProgress(...args);
    },
    async deleteImportRun(...args: Parameters<typeof original.deleteImportRun>) {
      if (hooks.failRollback) throw new Error("the rollback was refused");
      return original.deleteImportRun(...args);
    },
  };
});

const HEADER =
  "Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE";
const CHICAGO = "America/Chicago";
const PRESS = "Batches Press";
const MYSTERY = "Batches Mystery";

/** Seven workouts of 300 sets: 2,100 sets, so two batches of about 1,000. */
const WORKOUTS = 7;
const PER_WORKOUT = 300;

let userId: string;

beforeEach(async () => {
  hooks.beforeRunLock = undefined;
  hooks.beforeProgress = undefined;
  hooks.failRollback = false;
  calls.runLock = 0;
  calls.progress = 0;

  await db.delete(workoutImportRecords);
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  await seedCatalog();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "import-batches", displayName: "Lifter" });

  const created = await createCustomExercise({
    name: PRESS,
    modality: "strength",
    muscleSlugs: ["chest"],
    equipmentSlugs: ["barbell"],
    createdBy: userId,
  });
  if (!created.ok) throw new Error("the press fixture exercise was refused");
});

afterAll(async () => {
  await db.delete(workoutImportRecords);
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  await pool.end();
});

function history(workouts: number, perWorkout: number, name: string): string {
  const lines = [HEADER];

  for (let workout = 0; workout < workouts; workout += 1) {
    const at = new Date(Date.UTC(2026, 0, 1 + workout, 13)).toISOString().slice(0, 10);
    for (let set = 1; set <= perWorkout; set += 1) {
      lines.push(
        `${at} 07:00:00,Day ${String(workout)},1h,${name},${String(set)},${String(60 + workout)},5,,,,,`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}

const FILE = history(WORKOUTS, PER_WORKOUT, PRESS);

function upload(text: string = FILE) {
  return startWorkoutImport(userId, {
    fileName: "strong.csv",
    text,
    unit: "kg",
    timeZone: CHICAGO,
  });
}

async function count(query: string, params: unknown[] = []): Promise<number> {
  const result = await pool.query<{ n: number }>(query, params);
  return result.rows[0]?.n ?? -1;
}

const sessionsOf = (owner: string) =>
  count("select count(*)::int as n from workout_sessions where user_id = $1", [owner]);

/** A run row written straight to the table, as an upload leaves it mid-way. */
async function seedRunningRun(
  text: string,
  startedAt: Date,
  report: unknown = {},
): Promise<string> {
  const id = uuidv7();

  await db.insert(importRuns).values({
    id,
    userId,
    sourceName: "strong",
    fileHash: createHash("sha256").update(text, "utf8").digest("hex"),
    kind: "workout_history",
    status: "running",
    startedAt,
    rowsSeen: 10,
    report,
  });

  return id;
}

async function statusOf(runId: string): Promise<string | undefined> {
  const [row] = await db
    .select({ status: importRuns.status })
    .from(importRuns)
    .where(eq(importRuns.id, runId));
  return row?.status;
}

describe("an upload in batches", () => {
  it("commits the file as more than one transaction and shows its progress while running", async () => {
    const seen: { status: string; created: number; sessions: number }[] = [];

    // Read from another connection inside each batch, before its own progress
    // commits: the first batch finds the run empty, the second finds the first
    // batch's sets counted on a run that is still `running`.
    hooks.beforeProgress = async (call) => {
      const result = await pool.query<{ status: string; created: number }>(
        "select status, rows_created as created from import_runs where user_id = $1",
        [userId],
      );
      const row = result.rows[0];
      seen.push({
        status: row?.status ?? "missing",
        created: row?.created ?? -1,
        sessions: await sessionsOf(userId),
      });
      if (call > 2) throw new Error("more batches than the file needs");
    };

    const outcome = await upload();
    if (!outcome.ok) throw new Error(`refused: ${outcome.reason}`);

    expect(calls.progress).toBe(2);
    expect(seen[0]).toEqual({ status: "running", created: 0, sessions: 0 });
    expect(seen[1]?.status).toBe("running");
    expect(seen[1]?.created).toBeGreaterThanOrEqual(1_000);
    expect(seen[1]?.created).toBeLessThan(WORKOUTS * PER_WORKOUT);
    expect(seen[1]?.sessions).toBeGreaterThan(0);
    expect(seen[1]?.sessions).toBeLessThan(WORKOUTS);

    const [run] = await db
      .select()
      .from(importRuns)
      .where(eq(importRuns.id, outcome.runId));
    expect(run?.status).toBe("completed");
    expect(run?.rowsCreated).toBe(WORKOUTS * PER_WORKOUT);
    expect(run?.rowsFailed).toBe(0);
    expect(await sessionsOf(userId)).toBe(WORKOUTS);
  }, 120_000);

  it("lets the owner's other writes in between two batches", async () => {
    let reachedBetween = false;

    // The second batch's run lock is taken after the first has committed. A
    // separate transaction takes the owner's records lock there, with a short
    // timeout: it would wait for the whole upload if the lock were held across it.
    let locks = 0;
    hooks.beforeRunLock = async () => {
      locks += 1;
      if (locks !== 2) return;

      await db.transaction(async (tx) => {
        await tx.execute(sql`set local lock_timeout = '2s'`);
        await lockOwnerRecords(tx, userId);
        reachedBetween = true;
      });
    };

    const outcome = await upload();

    expect(outcome.ok).toBe(true);
    expect(reachedBetween).toBe(true);
  }, 120_000);

  it("writes each session with its day name already in the insert", async () => {
    const spy = vi.spyOn(pg.Client.prototype, "query");
    let statements: string[];

    try {
      await upload(history(3, 4, PRESS));
      statements = spy.mock.calls.map((call) => {
        const first: unknown = call[0];
        return typeof first === "string"
          ? first
          : ((first as { text?: string } | undefined)?.text ?? "");
      });
    } finally {
      spy.mockRestore();
    }

    expect(
      statements.filter((text) => text.startsWith('update "workout_sessions"')),
    ).toEqual([]);

    const result = await pool.query<{ name: string | null; captured: boolean }>(
      `select day_name_snapshot as name, day_name_snapshot_captured as captured
         from workout_sessions where user_id = $1 order by started_at`,
      [userId],
    );
    expect(result.rows).toEqual([
      { name: "Day 0", captured: true },
      { name: "Day 1", captured: true },
      { name: "Day 2", captured: true },
    ]);
  });
});

describe("an upload that fails between batches", () => {
  it("leaves no sessions, records or run behind, and the file can be sent again", async () => {
    hooks.beforeProgress = async (call) => {
      if (call === 2) throw new Error("the second batch failed");
    };

    await expect(upload()).rejects.toThrow("the second batch failed");

    expect(await sessionsOf(userId)).toBe(0);
    expect(
      await count("select count(*)::int as n from import_runs where user_id = $1", [
        userId,
      ]),
    ).toBe(0);
    expect(await count("select count(*)::int as n from workout_import_records")).toBe(
      0,
    );

    hooks.beforeProgress = undefined;
    const again = await upload();

    expect(again.ok).toBe(true);
    expect(await sessionsOf(userId)).toBe(WORKOUTS);
  }, 120_000);

  it("marks the run failed when the rollback fails too, and the file can still be sent again", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      hooks.beforeProgress = async (call) => {
        if (call === 2) {
          hooks.failRollback = true;
          throw new Error("the second batch failed");
        }
      };

      await expect(upload()).rejects.toThrow("the second batch failed");
    } finally {
      errors.mockRestore();
    }

    const runs = await db
      .select({ id: importRuns.id, status: importRuns.status })
      .from(importRuns)
      .where(eq(importRuns.userId, userId));
    expect(runs.map((run) => run.status)).toEqual(["failed"]);
    const partial = await sessionsOf(userId);
    expect(partial).toBeGreaterThan(0);
    expect(partial).toBeLessThan(WORKOUTS);

    hooks.failRollback = false;
    hooks.beforeProgress = undefined;
    const again = await upload();

    // What the failed run did write is the repeat; the rest is written now.
    expect(again.ok).toBe(true);
    expect(await sessionsOf(userId)).toBe(WORKOUTS);
  }, 120_000);
});

describe("a run that is still being written", () => {
  const SMALL = history(2, 2, PRESS);

  it("refuses the same file while the run is fresh", async () => {
    await seedRunningRun(SMALL, new Date(Date.now() - 60_000));

    expect(await upload(SMALL)).toEqual({ ok: false, reason: "already_imported" });
  });

  it("fails a run that stopped writing, and takes the file again", async () => {
    const stale = await seedRunningRun(SMALL, new Date(Date.now() - 6 * 60_000));

    const outcome = await upload(SMALL);

    expect(outcome.ok).toBe(true);
    expect(await statusOf(stale)).toBe("failed");
  });

  it("does not answer a name or discard it while it is fresh", async () => {
    const fresh = await seedRunningRun(SMALL, new Date(Date.now() - 60_000));

    expect(
      await resolveMapping(userId, fresh, {
        sourceName: MYSTERY,
        exerciseId: uuidv7(),
      }),
    ).toEqual({ ok: false, reason: "not_found" });
    expect(await deleteWorkoutImport(userId, fresh)).toEqual({
      ok: false,
      reason: "changed",
    });
    expect(await statusOf(fresh)).toBe("running");
  });

  it("can be discarded once it is stale", async () => {
    const stale = await seedRunningRun(SMALL, new Date(Date.now() - 6 * 60_000));

    expect(await deleteWorkoutImport(userId, stale)).toEqual({ ok: true });
    expect(await statusOf(stale)).toBeUndefined();
  });
});

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

describe("a run's heartbeat", () => {
  const SMALL = history(2, 2, PRESS);

  it("stamps each committed batch on the run", async () => {
    const before = Date.now();
    const outcome = await upload();
    if (!outcome.ok) throw new Error("the upload was refused");

    const [row] = await db
      .select({ report: importRuns.report })
      .from(importRuns)
      .where(eq(importRuns.id, outcome.runId));
    const stamp = (row?.report as { progressAt?: string } | undefined)?.progressAt;

    expect(typeof stamp).toBe("string");
    expect(Date.parse(stamp ?? "")).toBeGreaterThanOrEqual(before - 1_000);
    // The run's own report is kept beside it.
    expect((row?.report as { fileName?: string } | undefined)?.fileName).toBe(
      "strong.csv",
    );
  }, 120_000);

  it("keeps a run live that began long ago but wrote a batch a moment ago", async () => {
    const live = await seedRunningRun(SMALL, minutesAgo(40), {
      progressAt: minutesAgo(1).toISOString(),
    });

    expect(await upload(SMALL)).toEqual({ ok: false, reason: "already_imported" });
    expect(await statusOf(live)).toBe("running");
    expect(await deleteWorkoutImport(userId, live)).toEqual({
      ok: false,
      reason: "changed",
    });
  });

  it("fails a run that has not written a batch for five minutes, whenever it began", async () => {
    const quiet = await seedRunningRun(SMALL, minutesAgo(40), {
      progressAt: minutesAgo(6).toISOString(),
    });

    expect((await upload(SMALL)).ok).toBe(true);
    expect(await statusOf(quiet)).toBe("failed");
  });

  it("reads a stamp that is not a time as no stamp, and counts from the start", async () => {
    const garbled = await seedRunningRun(SMALL, minutesAgo(6), {
      progressAt: "a while back",
    });

    expect((await upload(SMALL)).ok).toBe(true);
    expect(await statusOf(garbled)).toBe("failed");
  });
});

describe("a run that did not finish", () => {
  const WAITING = history(2, 2, MYSTERY);

  async function waitingRun(): Promise<string> {
    const outcome = await upload(WAITING);
    if (!outcome.ok) throw new Error("the upload was refused");
    return outcome.runId;
  }

  const answer = (runId: string) =>
    resolveMapping(userId, runId, { sourceName: MYSTERY, exerciseId: uuidv7() });

  it("refuses an answer for a failed run, and leaves it as it was", async () => {
    const runId = await waitingRun();
    await db
      .update(importRuns)
      .set({ status: "failed" })
      .where(eq(importRuns.id, runId));

    expect(await answer(runId)).toEqual({ ok: false, reason: "run_failed" });
    expect(await statusOf(runId)).toBe("failed");
  });

  it("refuses an answer for a run that has gone quiet before it is swept", async () => {
    const runId = await waitingRun();
    await db
      .update(importRuns)
      .set({
        status: "running",
        startedAt: minutesAgo(6),
        completedAt: null,
        report: {},
      })
      .where(eq(importRuns.id, runId));

    expect(await answer(runId)).toEqual({ ok: false, reason: "run_failed" });
  });

  it("is left out of the runs waiting on a name, and offers no names itself", async () => {
    const runId = await waitingRun();
    const waiting = async () => {
      const listed = await listWorkoutImports(userId, { filter: "pending" });
      if (!listed.ok) throw new Error("the list was refused");
      return listed.page.runs.map((run) => run.id);
    };

    expect(await waiting()).toEqual([runId]);

    await db
      .update(importRuns)
      .set({ status: "failed" })
      .where(eq(importRuns.id, runId));

    expect(await waiting()).toEqual([]);
    expect((await readWorkoutImport(userId, runId))?.pendingNames).toEqual([]);
    // It is still a run to find and discard.
    const all = await listWorkoutImports(userId, { filter: "recent" });
    expect(all.ok && all.page.runs.map((run) => run.id)).toEqual([runId]);
    expect(await deleteWorkoutImport(userId, runId)).toEqual({ ok: true });
  });

  it("still answers a completed run that is waiting on a name", async () => {
    const runId = await waitingRun();

    const outcome = await answer(runId);

    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.reason).toBe("unknown_exercise");
  });
});

describe("planner statistics after an upload", () => {
  /** The SQL of every statement sent while `body` runs. */
  async function statementsDuring(body: () => Promise<unknown>): Promise<string[]> {
    const spy = vi.spyOn(pg.Client.prototype, "query");
    try {
      await body();
      return spy.mock.calls.map((call) => {
        const first: unknown = call[0];
        if (typeof first === "string") return first;
        return (first as { text?: string } | undefined)?.text ?? "";
      });
    } finally {
      spy.mockRestore();
    }
  }

  const analyses = (statements: string[]) =>
    statements.filter((text) => /^\s*analyze\b/i.test(text));

  it("analyses the import tables once a file of two thousand rows or more has closed", async () => {
    const statements = await statementsDuring(() => upload());

    const [only, ...rest] = analyses(statements);
    expect(rest).toEqual([]);
    for (const table of [
      "import_runs",
      "workout_import_records",
      "workout_sessions",
      "set_logs",
      "personal_records",
    ]) {
      expect(only).toContain(`"${table}"`);
    }
    // After the run's last transaction committed, so outside every batch.
    const at = statements.indexOf(only ?? "");
    expect(statements[at - 1]).toMatch(/^\s*commit/i);
    expect(statements.slice(at + 1)).toEqual([]);
  }, 120_000);

  it("leaves a small file alone", async () => {
    const statements = await statementsDuring(() => upload(history(2, 2, PRESS)));

    expect(analyses(statements)).toEqual([]);
  });
});
