import "fake-indexeddb/auto";

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uuidv7 } from "uuidv7";

import { queueCheckin } from "@/features/today/checkin-operation";
import { checkinReadSchema, type CheckinRead } from "@/lib/checkins/contract";
import {
  editCheckinDraft,
  emptyCheckinDraft,
  mergeCheckinDraft,
  projectCheckin,
  type CheckinDraft,
  type CheckinProjection,
} from "@/lib/checkins/projection";
import { checkinClock } from "@/lib/checkins/read-query";
import { createOfflineDb, type OfflineDb } from "@/lib/offline/db";
import { countPendingOps, listAllOps } from "@/lib/offline/queue";
import { createSyncEngine, type SyncEngine } from "@/lib/offline/sync-engine";
import { toCheckinPatch, type TypedBodyweight } from "@/lib/workouts/checkin-form";
import { db, pool } from "@/server/db/client";
import { users } from "@/server/db/schema";

import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * The check-in editor's saves reaching real Postgres through the real queue.
 *
 * The DOM suite proves what the editor puts in the queue; this proves what
 * those payloads do when the sync engine delivers them. Nothing is mocked but
 * the auth guard (so a signed-in caller exists without a ceremony): `fetch` is
 * pointed at the Route Handlers, so the engine's own `postOperation`, the
 * operation schema, the ledger, `upsertCheckin` and the read route are all in
 * the path — the same arrangement as the offline drain suite.
 *
 * Each save is built the way the editor builds it: a projection over the
 * server's answer (or over nothing, offline) and the device's queue, a draft
 * merged from it, the person's edits, and `toCheckinPatch` over the lot. The
 * weigh-ins are queued the way the Stats and logger sheets queue them — a date
 * and a weight and nothing else.
 */

const signedInUser = { id: "", displayName: "Lifter", isAdmin: false };

vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));

const { POST: postOperationRoute } = await import("@/app/api/workouts/ops/route");
const { POST: postBatchRoute } = await import("@/app/api/workouts/ops/batch/route");
const { GET: getSnapshotRoute } = await import("@/app/api/workouts/snapshot/route");
const { GET: getCheckinRoute } = await import("@/app/api/checkins/[date]/route");

const DATE = "2026-09-23";
const CHECKIN_PATH = `/api/checkins/${DATE}`;

const realFetch = globalThis.fetch;

/** Routes the app's own relative URLs to the handlers that serve them. */
function routeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : String(input);

  if (url === "/api/workouts/ops") {
    return postOperationRoute(
      new Request("http://localhost/api/workouts/ops", {
        method: "POST",
        headers: { "content-type": "application/json", ...init?.headers },
        body: init?.body as string,
      }),
    );
  }

  if (url === "/api/workouts/ops/batch") {
    return postBatchRoute(
      new Request("http://localhost/api/workouts/ops/batch", {
        method: "POST",
        headers: { "content-type": "application/json", ...init?.headers },
        body: init?.body as string,
      }),
    );
  }

  if (url === "/api/workouts/snapshot") {
    return getSnapshotRoute(
      new Request("http://localhost/api/workouts/snapshot", {
        ...(init?.headers ? { headers: init.headers } : {}),
      }),
    );
  }

  if (url === CHECKIN_PATH) {
    return getCheckinRoute(new Request(`http://localhost${CHECKIN_PATH}`), {
      params: Promise.resolve({ date: DATE }),
    });
  }

  return Promise.reject(new Error(`Unexpected request to ${url}`));
}

let offline: OfflineDb;
let engines: SyncEngine[] = [];
let counter = 0;

beforeEach(async () => {
  await resetWorkouts();
  await db.delete(users);

  signedInUser.id = uuidv7();
  await db.insert(users).values({
    id: signedInUser.id,
    username: "checkin-editor-1",
    displayName: "Lifter",
  });

  offline = createOfflineDb(`checkin-editor-drain-${(counter += 1)}`);
  globalThis.fetch = routeFetch as typeof fetch;
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  for (const created of engines) created.stop();
  engines = [];
  offline.close();
  await offline.delete();
});

afterAll(async () => {
  await resetWorkouts();
  await db.delete(users);
  await pool.end();
});

/** Delivers everything queued, with the engine production uses. */
async function drain(): Promise<number> {
  const created = createSyncEngine({ db: offline, queueOwnerId: signedInUser.id });
  engines.push(created);
  const outcome = await created.drain();
  expect(outcome.failedGroups).toEqual([]);
  expect(await countPendingOps(offline)).toBe(0);
  return outcome.sent;
}

/** What the server stores for the day, through the route the editor reads. */
async function stored(): Promise<CheckinRead> {
  const response = await routeFetch(CHECKIN_PATH);
  expect(response.status).toBe(200);
  return checkinReadSchema.parse(await response.json());
}

/**
 * The editor's view of the day: the server's answer when `online`, none when
 * not, and this device's queue laid over it either way.
 */
async function project(online: boolean): Promise<CheckinProjection> {
  const baseline = online
    ? {
        ownerId: signedInUser.id,
        date: DATE,
        requestedAt: checkinClock(),
        read: await stored(),
      }
    : null;

  return projectCheckin({
    ownerId: signedInUser.id,
    date: DATE,
    baseline,
    queue: { ownerId: signedInUser.id, ops: await listAllOps(offline) },
  });
}

type Edit = Parameters<typeof editCheckinDraft>;

/**
 * One save from the Today sheet: open, edit, save. Returns the payload it
 * queued, so a case can say exactly what went on the wire.
 */
async function saveFromEditor(input: {
  online: boolean;
  edits?: ReadonlyArray<[Edit[1], Edit[2]]>;
  bodyweight?: TypedBodyweight;
}) {
  const projection = await project(input.online);
  let draft: CheckinDraft = mergeCheckinDraft(
    emptyCheckinDraft(signedInUser.id, DATE),
    projection,
  );
  for (const [field, answer] of input.edits ?? []) {
    draft = editCheckinDraft(draft, field, answer);
  }

  const patch = toCheckinPatch({
    draft,
    projection,
    bodyweight: input.bodyweight ?? null,
  });
  if (patch === null) throw new Error("the editor would have nothing to save");

  await queueCheckin(offline, patch);
  return patch;
}

/** A weigh-in from the Stats card or the logger: the sheet's own payload. */
async function weighIn(kg: number): Promise<void> {
  await queueCheckin(offline, { date: DATE, bodyweightKg: kg });
}

const value = <T>(v: T) => ({ kind: "value" as const, value: v });

const FULL_DAY: ReadonlyArray<[Edit[1], Edit[2]]> = [
  ["energy", value(4)],
  ["soreness", value(2)],
  ["sleepQuality", value(5)],
  ["notes", value("Slept well")],
];

describe("check-in edits delivered by the real drain", () => {
  it("keeps every recovery answer through a Stats weigh-in and then a logger weigh-in", async () => {
    await saveFromEditor({ online: true, edits: FULL_DAY });
    expect(await drain()).toBe(1);

    await weighIn(81.2);
    expect(await drain()).toBe(1);

    await weighIn(81.4);
    expect(await drain()).toBe(1);

    expect(await stored()).toEqual({
      date: DATE,
      checkin: { energy: 4, soreness: 2, sleepQuality: 5, notes: "Slept well" },
      bodyweightKg: 81.4,
    });
  });

  it("replays recovery, then weight, then a one-field correction, all queued offline", async () => {
    const first = await saveFromEditor({ online: false, edits: FULL_DAY });
    const second = await saveFromEditor({
      online: false,
      bodyweight: { value: 80, unit: "kg" },
    });
    // The third editor sees the first two in the queue, so it knows the day
    // and sends only the correction.
    const third = await saveFromEditor({
      online: false,
      edits: [["soreness", value(1)]],
    });

    expect(first).toEqual({
      date: DATE,
      energy: 4,
      soreness: 2,
      sleepQuality: 5,
      notes: "Slept well",
    });
    expect(second).toEqual({ date: DATE, bodyweightKg: 80 });
    expect(third).toEqual({ date: DATE, soreness: 1 });

    expect(await drain()).toBe(3);

    expect(await stored()).toEqual({
      date: DATE,
      checkin: { energy: 4, soreness: 1, sleepQuality: 5, notes: "Slept well" },
      bodyweightKg: 80,
    });
  });

  it("changes only energy when reopened offline over answers it could not load", async () => {
    await saveFromEditor({
      online: true,
      edits: FULL_DAY,
      bodyweight: { value: 82, unit: "kg" },
    });
    await drain();

    // Offline, nothing queued, nothing read: every field unknown. The person
    // changes energy and nothing else.
    const patch = await saveFromEditor({
      online: false,
      edits: [["energy", value(1)]],
    });
    expect(patch).toEqual({ date: DATE, energy: 1 });

    expect(await drain()).toBe(1);

    expect(await stored()).toEqual({
      date: DATE,
      checkin: { energy: 1, soreness: 2, sleepQuality: 5, notes: "Slept well" },
      bodyweightKg: 82,
    });
  });

  it("clears the note and nothing else", async () => {
    await saveFromEditor({
      online: true,
      edits: FULL_DAY,
      bodyweight: { value: 82, unit: "kg" },
    });
    await drain();

    const patch = await saveFromEditor({
      online: true,
      edits: [["notes", { kind: "empty" }]],
    });
    expect(patch).toEqual({ date: DATE, notes: null });

    expect(await drain()).toBe(1);

    expect(await stored()).toEqual({
      date: DATE,
      checkin: { energy: 4, soreness: 2, sleepQuality: 5, notes: null },
      bodyweightKg: 82,
    });
  });
});
