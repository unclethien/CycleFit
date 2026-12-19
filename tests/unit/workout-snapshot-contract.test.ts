import { describe, expect, it } from "vitest";

import {
  cycleDayCountOf,
  workoutSnapshotSchema,
  SNAPSHOT_KEYS,
  type WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";
// Type-only, and load-bearing that it stays that way: the server module imports
// `server-only` and a database client, neither of which belongs in a pure unit
// test. A type import is erased entirely, so this costs nothing at runtime while
// still failing `tsc` the moment the two shapes disagree.
import type { WorkoutSnapshot } from "@/server/services/workout-snapshot";

/**
 * The client's snapshot schema against the server's own type.
 *
 * `GET /api/workouts/snapshot` is the offline cold start's only input, and the
 * two ends of it are written twice: once as Drizzle-derived types in
 * `workout-snapshot.ts`, once as a browser-safe Zod schema the client validates
 * with. Nothing in the compiler connects them, so a column added to the snapshot
 * would be silently stripped on the way into Dexie and simply never appear in the
 * logger — with no error anywhere.
 *
 * The enum tuples in `operations.ts` are pinned against the Postgres enums by the
 * same kind of test, for the same reason.
 */

type Extends<A, B> = A extends B ? true : false;

/**
 * Mutual assignability, which needs both directions.
 *
 * Server-to-client catches a field the client demands and the server never
 * sends. Client-to-server catches a field the server sends and the client's
 * schema would drop on the floor.
 *
 * Written as values rather than as bare type aliases so that a break is a
 * compile error (`false` is not assignable to `true`) AND is visible as a failing
 * assertion below — a type alias nobody reads is a check that can be deleted by
 * accident without anything noticing.
 */
const serverFitsClient: Extends<WorkoutSnapshot, WorkoutSnapshotPayload> = true;
// Legacy caches may omit provenance, the cycle's length, the zone the copy was
// built for, the day a waiting cycle begins, and an exercise's slug and demo
// videos, whether an exercise is assisted, whether it takes a load, and its
// text details (and, within them, the steps), and when an exercise was
// substituted. Every new server snapshot supplies all of them but the details,
// which are sent only for the workout's own exercises. The retired flag is sent only when true, so it is optional on
// both sides.
type ServerActiveSession = NonNullable<WorkoutSnapshot["activeSession"]>;
type LegacyCompatibleSnapshot = Omit<
  WorkoutSnapshot,
  "activeSession" | "todayPlan" | "preferences" | "exerciseNames"
> & {
  activeSession:
    | (Omit<ServerActiveSession, "exerciseLogs"> & {
        exerciseLogs: (Omit<
          ServerActiveSession["exerciseLogs"][number],
          "substitutedAt"
        > & { substitutedAt?: string | null | undefined })[];
      })
    | null;
  exerciseNames: (Omit<
    WorkoutSnapshot["exerciseNames"][number],
    "slug" | "demoVideos" | "retired" | "assisted" | "takesLoad" | "details"
  > & {
    retired?: true | undefined;
    assisted?: boolean | undefined;
    takesLoad?: boolean | undefined;
    details?:
      | (Omit<
          NonNullable<WorkoutSnapshot["exerciseNames"][number]["details"]>,
          "instructions"
        > & {
          instructions?: string | null | undefined;
        })
      | undefined;
    slug?: string | undefined;
    demoVideos?: WorkoutSnapshot["exerciseNames"][number]["demoVideos"] | undefined;
  })[];
  todayPlan:
    | (Omit<
        NonNullable<WorkoutSnapshot["todayPlan"]>,
        "planRevision" | "cycleDayCount"
      > & {
        planRevision?: number | undefined;
        cycleDayCount?: number | undefined;
      })
    | null;
  preferences: Omit<
    WorkoutSnapshot["preferences"],
    | "timezone"
    | "upcomingCycleStartsOn"
    | "upcomingCycleHasEarlierPlan"
    | "endedCycleEndsOn"
    | "draftCycle"
    | "freestyleExerciseIds"
  > & {
    timezone?: string | null | undefined;
    upcomingCycleStartsOn?: string | null | undefined;
    upcomingCycleHasEarlierPlan?: boolean | undefined;
    endedCycleEndsOn?: string | null | undefined;
    draftCycle?: WorkoutSnapshot["preferences"]["draftCycle"] | undefined;
    freestyleExerciseIds?: string[] | undefined;
  };
};
const clientFitsServer: Extends<WorkoutSnapshotPayload, LegacyCompatibleSnapshot> =
  true;

/** A fully-populated snapshot, typed by the SERVER's definition. */
const populated: WorkoutSnapshot = {
  activeSession: {
    id: "018f9c3a-0000-7000-8000-000000000001",
    cycleId: "018f9c3a-0000-7000-8000-000000000002",
    workoutDayId: "018f9c3a-0000-7000-8000-000000000003",
    startedAt: "2026-08-25T17:00:00.000Z",
    timezone: "America/Chicago",
    energy: 4,
    soreness: 2,
    notes: "felt strong",
    exerciseLogs: [
      {
        id: "018f9c3a-0000-7000-8000-000000000004",
        plannedExerciseId: "018f9c3a-0000-7000-8000-000000000005",
        exerciseId: "018f9c3a-0000-7000-8000-000000000006",
        position: 0,
        substituted: true,
        substitutionReason: null,
        substitutedAt: "2026-08-25T17:03:00.000Z",
        painFlag: false,
        notes: null,
        setLogs: [
          {
            id: "018f9c3a-0000-7000-8000-000000000007",
            exerciseLogId: "018f9c3a-0000-7000-8000-000000000004",
            setNumber: 1,
            isWarmup: false,
            completed: true,
            side: "both",
            loadKg: "60.00",
            addedLoadKg: null,
            assistedLoadKg: null,
            bodyweightKg: null,
            reps: 8,
            durationSeconds: null,
            distanceM: null,
            speedKmh: null,
            inclinePct: null,
            rir: 2,
            rpe: null,
            effortScale: "rir",
            entryUnit: "lb",
            completedAt: "2026-08-25T17:05:00.000Z",
          },
        ],
      },
    ],
  },
  todayPlan: {
    planRevision: 3,
    preparation: "cHJlcGFyYXRpb24tYm9keQ.c2lnbmF0dXJl",
    cycleId: "018f9c3a-0000-7000-8000-000000000002",
    cycleStartsOn: "2026-08-24",
    cycleDayCount: 14,
    date: "2026-08-25",
    dayOffset: 1,
    workoutDayId: "018f9c3a-0000-7000-8000-000000000003",
    name: "Lower A",
    isRest: false,
    estimatedMinutes: 55,
    notes: null,
    groups: [
      {
        id: "018f9c3a-0000-7000-8000-000000000008",
        kind: "superset",
        label: "A",
        rounds: 3,
        restSecondsAfter: 120,
        position: 0,
      },
    ],
    plannedExercises: [
      {
        id: "018f9c3a-0000-7000-8000-000000000005",
        exerciseId: "018f9c3a-0000-7000-8000-000000000006",
        position: 0,
        groupId: "018f9c3a-0000-7000-8000-000000000008",
        groupPosition: 0,
        sets: 3,
        repMin: 6,
        repMax: 8,
        targetLoadKg: "60.00",
        targetRir: 2,
        targetRpe: null,
        targetDurationSeconds: null,
        targetDistanceM: null,
        targetAssistedLoadKg: null,
        restSeconds: 150,
        progressionStrategy: "double_progression",
        note: null,
        previousPerformance: {
          exerciseId: "018f9c3a-0000-7000-8000-000000000006",
          sessionId: "018f9c3a-0000-7000-8000-000000000009",
          performedAt: "2026-08-22T17:00:00.000Z",
          sets: [
            {
              setNumber: 1,
              side: "both",
              isWarmup: false,
              loadKg: "57.50",
              addedLoadKg: null,
              assistedLoadKg: null,
              bodyweightKg: null,
              reps: 8,
              durationSeconds: null,
              distanceM: null,
              speedKmh: null,
              inclinePct: null,
              rir: 3,
              rpe: null,
              effortScale: "rir",
              entryUnit: "lb",
            },
          ],
        },
        prescription: {
          policy: "double",
          kind: "up",
          unit: "lb",
          weight: 132.5,
          reps: 6,
          sets: null,
          seconds: null,
          why: [
            "Top of the rep range in every set. {0} {1} more, back to {2} reps.",
            5,
            "lb",
            6,
          ],
        },
      },
    ],
    progress: { sessionsDone: 4, streakWeeks: 2 },
  },
  exerciseNames: [
    {
      id: "018f9c3a-0000-7000-8000-000000000006",
      name: "Back Squat",
      modality: "strength",
      laterality: "bilateral",
      assisted: false,
      substitutionFor: [],
      mediaGifPath: null,
      mediaImagePath: null,
      slug: "back-squat",
      demoVideos: [{ url: "https://youtu.be/5jDEulwWs04", position: 1 }],
      takesLoad: true,
      details: {
        description: null,
        instructions: "Brace and sit down between your heels.\nDrive back up.",
        primaryMuscles: ["Quadriceps", "Gluteus Maximus"],
        secondaryMuscles: ["Adductor Magnus"],
        equipment: ["Barbell"],
      },
    },
  ],
  preferences: {
    unitSystem: "imperial",
    effortScale: "rir",
    bodyweightKg: null,
    bodyweightRecordedOn: null,
    restTimerDefaultSeconds: 150,
    wakeLockEnabled: false,
    // The zone `todayPlan.date` was computed in, so a device can tell whether
    // its saved copy is still for today without asking the server.
    timezone: "America/Chicago",
    // Null because this copy has a plan for today, which is the only reason a
    // cycle's start date would be worth naming.
    upcomingCycleStartsOn: null,
    upcomingCycleHasEarlierPlan: false,
    // Null for the same reason: there is a plan for today, so no cycle has
    // run out.
    endedCycleEndsOn: null,
    // Null for the same reason: a plan for today means a live cycle exists.
    draftCycle: null,
    // The exercise the picker would offer on a rest day, which the snapshot
    // carries whatever today holds.
    freestyleExerciseIds: ["018f9c3a-0000-7000-8000-000000000006"],
  },
};

describe("the snapshot wire contract", () => {
  it("carries the preparation proof and reads an older cache as simply not having one", () => {
    expect(workoutSnapshotSchema.parse(populated).todayPlan?.preparation).toBe(
      populated.todayPlan?.preparation,
    );

    const { preparation: _omitted, ...legacy } = populated.todayPlan!;
    const cached = workoutSnapshotSchema.parse({ ...populated, todayPlan: legacy });
    // Absent rather than invalid: a workout cached before the proof existed is
    // still a workout the user can perform, they just cannot shorten it until
    // one online refresh.
    expect(cached.todayPlan).not.toHaveProperty("preparation");
    expect(cached.todayPlan?.plannedExercises).toHaveLength(1);

    expect(
      workoutSnapshotSchema.parse({
        ...populated,
        todayPlan: { ...legacy, preparation: null },
      }).todayPlan?.preparation,
    ).toBeNull();
    expect(
      workoutSnapshotSchema.safeParse({
        ...populated,
        todayPlan: { ...legacy, preparation: "a".repeat(32 * 1024 + 1) },
      }).success,
    ).toBe(false);
  });
  it("preserves revision zero and leaves legacy revision unknown", () => {
    const { planRevision: _omitted, ...legacy } = populated.todayPlan!;
    expect(
      workoutSnapshotSchema.parse({ ...populated, todayPlan: legacy }).todayPlan,
    ).not.toHaveProperty("planRevision");
    expect(
      workoutSnapshotSchema.parse({
        ...populated,
        todayPlan: { ...legacy, planRevision: 0 },
      }).todayPlan?.planRevision,
    ).toBe(0);
  });
  it("carries a first cycle's length and reads an older cache as fourteen days", () => {
    const seventeen = workoutSnapshotSchema.parse({
      ...populated,
      todayPlan: { ...populated.todayPlan!, cycleDayCount: 17 },
    }).todayPlan!;
    expect(cycleDayCountOf(seventeen)).toBe(17);

    const bound = (cycleDayCount: number) =>
      workoutSnapshotSchema.safeParse({
        ...populated,
        todayPlan: { ...populated.todayPlan!, cycleDayCount },
      }).success;
    // Only the lower bound is checked: a plan longer than any the app has seen
    // must parse, or an installed client would keep a stale cache.
    expect([10, 11, 12, 18, 19, 20, 28, 35].map(bound)).toEqual([
      false,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
    ]);

    const { cycleDayCount: _omitted, ...legacy } = populated.todayPlan!;
    const cached = workoutSnapshotSchema.parse({ ...populated, todayPlan: legacy });
    expect(cached.todayPlan).not.toHaveProperty("cycleDayCount");
    expect(cycleDayCountOf(cached.todayPlan!)).toBe(14);
  });
  it("retains individual targets through JSON caching and falls back for unknown versions", () => {
    const wire = JSON.parse(JSON.stringify(populated));
    const exercise = wire.todayPlan.plannedExercises[0];
    exercise.plannedSets = {
      version: 1,
      items: [
        {
          setNumber: 1,
          role: "warmup",
          reps: 12,
          durationSeconds: null,
          tempo: "30X0",
        },
      ],
    };
    expect(
      workoutSnapshotSchema.parse(wire).todayPlan?.plannedExercises[0]?.plannedSets,
    ).toEqual(exercise.plannedSets);
    exercise.plannedSets.version = 99;
    const fallback = workoutSnapshotSchema.parse(wire).todayPlan?.plannedExercises[0];
    expect(fallback?.plannedSets).toBeNull();
    expect(fallback?.repMin).toBe(6);
  });
  it("carries the freestyle exercise list in order and reads an older cache as absent", () => {
    const first = "018f9c3a-0000-7000-8000-0000000000a1";
    const second = "018f9c3a-0000-7000-8000-0000000000a2";
    const parsed = workoutSnapshotSchema.parse({
      ...populated,
      preferences: { ...populated.preferences, freestyleExerciseIds: [second, first] },
    });
    expect(parsed.preferences.freestyleExerciseIds).toEqual([second, first]);

    const { freestyleExerciseIds: _omitted, ...legacy } = populated.preferences;
    const cached = workoutSnapshotSchema.parse({ ...populated, preferences: legacy });
    expect(cached.preferences.freestyleExerciseIds).toBeUndefined();
  });

  it("has no ceiling on the freestyle list, so a server that raises its bound cannot pin a stale cache", () => {
    const ids = Array.from(
      { length: 120 },
      (_, index) => `018f9c3a-0000-7000-8000-${String(index).padStart(12, "0")}`,
    );
    expect(
      workoutSnapshotSchema.safeParse({
        ...populated,
        preferences: { ...populated.preferences, freestyleExerciseIds: ids },
      }).success,
    ).toBe(true);
    expect(
      workoutSnapshotSchema.safeParse({
        ...populated,
        preferences: { ...populated.preferences, freestyleExerciseIds: ["not-an-id"] },
      }).success,
    ).toBe(false);
  });

  it("describes the same shape as the server's own type, in both directions", () => {
    expect(serverFitsClient).toBe(true);
    expect(clientFitsServer).toBe(true);
  });

  it("accepts a fully-populated snapshot as the server types it", () => {
    const parsed = workoutSnapshotSchema.safeParse(populated);

    expect(parsed.success).toBe(true);
    // Equality, not just success: a field the schema does not declare would be
    // stripped here, and stripping is exactly the silent failure this guards.
    expect(parsed.data).toEqual(populated);
  });

  it("accepts the empty snapshot a user with no cycle gets", () => {
    const parsed = workoutSnapshotSchema.safeParse({
      activeSession: null,
      todayPlan: null,
      exerciseNames: [],
      // Present even for a user with nothing planned: the logger's unit and
      // effort scale are profile defaults, never absent.
      preferences: {
        unitSystem: "imperial",
        effortScale: "rir",
        bodyweightKg: null,
        bodyweightRecordedOn: null,
        restTimerDefaultSeconds: 120,
        wakeLockEnabled: true,
      },
    });

    expect(parsed.success).toBe(true);
  });

  it("survives a JSON round trip, which is how it actually arrives", () => {
    const overTheWire: unknown = JSON.parse(JSON.stringify(populated));
    expect(workoutSnapshotSchema.safeParse(overTheWire).success).toBe(true);
  });

  it("declares exactly the keys the response carries", () => {
    expect([...SNAPSHOT_KEYS]).toEqual(Object.keys(populated));
  });

  it("rejects a response missing a top-level key", () => {
    // A torn snapshot must not reach Dexie: §2 has the client overwrite its cache
    // wholesale, so a half-written one becomes what an offline cold start shows.
    const { todayPlan: _omitted, ...withoutPlan } = populated;
    expect(workoutSnapshotSchema.safeParse(withoutPlan).success).toBe(false);
  });

  /**
   * The reason the timer settings carry `.default()` instead of being required.
   *
   * A snapshot cached by the build before they existed has to keep parsing:
   * `readSnapshot` parses whatever Dexie holds, and a failure there reads back
   * as "no cached workout" — which is what an offline cold start renders. A
   * required field would therefore have emptied the logger for anyone who
   * force-quit into airplane mode before their next online refresh.
   */
  it("still reads a snapshot cached before the timer settings existed", () => {
    const cached: unknown = {
      ...populated,
      preferences: { unitSystem: "metric", effortScale: "rpe" },
    };

    const parsed = workoutSnapshotSchema.safeParse(cached);

    expect(parsed.success).toBe(true);
    expect(parsed.data?.preferences).toEqual({
      unitSystem: "metric",
      effortScale: "rpe",
      // The same values `user_profiles` would have given them.
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
    });
  });

  /**
   * The zone is what lets a device decide whether its saved copy is still for
   * today. A cache written before it existed simply cannot answer that, and
   * must say so rather than fall back to the device's own zone — which is a
   * different day for anyone training away from home.
   */
  it("keeps the zone the plan date was computed in, and tolerates its absence", () => {
    expect(workoutSnapshotSchema.parse(populated).preferences.timezone).toBe(
      "America/Chicago",
    );

    const { timezone: _omitted, ...withoutZone } = populated.preferences;
    const cached: unknown = { ...populated, preferences: withoutZone };

    const parsed = workoutSnapshotSchema.safeParse(cached);

    expect(parsed.success).toBe(true);
    expect(parsed.data?.preferences.timezone ?? null).toBeNull();
  });

  it("carries a draft's summary and reads a copy cached before it as having none", () => {
    const draftCycle = {
      id: "018f9c3a-0000-7000-8000-000000000009",
      startsOn: "2026-09-01",
      endsOn: "2026-09-14",
      goal: "Build strength",
      dayCount: 14,
    };
    const withDraft: unknown = {
      ...populated,
      todayPlan: null,
      preferences: { ...populated.preferences, draftCycle },
    };

    expect(workoutSnapshotSchema.parse(withDraft).preferences.draftCycle).toEqual(
      draftCycle,
    );

    const { draftCycle: _omitted, ...withoutDraft } = populated.preferences;
    const cached: unknown = { ...populated, preferences: withoutDraft };
    const parsed = workoutSnapshotSchema.safeParse(cached);

    expect(parsed.success).toBe(true);
    expect(parsed.data?.preferences.draftCycle ?? null).toBeNull();
  });

  it("still reads a snapshot cached before the cycle progress existed", () => {
    const { progress: _omitted, ...planWithout } = populated.todayPlan!;
    const cached: unknown = { ...populated, todayPlan: planWithout };

    const parsed = workoutSnapshotSchema.safeParse(cached);

    expect(parsed.success).toBe(true);
    expect(parsed.data?.todayPlan?.progress).toEqual({
      sessionsDone: 0,
      streakWeeks: 0,
    });
  });

  it("still reads a snapshot cached before prescriptions existed", () => {
    const planned = populated.todayPlan!.plannedExercises[0]!;
    const { prescription: _omitted, ...plannedWithout } = planned;
    const cached: unknown = {
      ...populated,
      todayPlan: { ...populated.todayPlan, plannedExercises: [plannedWithout] },
    };

    const parsed = workoutSnapshotSchema.safeParse(cached);

    expect(parsed.success).toBe(true);
    // Null, not absent: the logger reads "no prescription", never undefined.
    expect(parsed.data?.todayPlan?.plannedExercises[0]?.prescription).toBeNull();
  });

  it("still reads a snapshot cached before exercises carried the assisted flag", () => {
    const [name] = populated.exerciseNames;
    if (!name) throw new Error("fixture has no exercise name");
    const { assisted: _omitted, ...nameWithout } = name;
    const cached: unknown = { ...populated, exerciseNames: [nameWithout] };

    const parsed = workoutSnapshotSchema.safeParse(cached);

    expect(parsed.success).toBe(true);
    // Absent, not false: an old cache cannot say, and the plan target still
    // decides the row's variant for it.
    expect(parsed.data?.exerciseNames[0]?.assisted).toBeUndefined();
  });

  it("carries whether an exercise takes a load and its text details", () => {
    const parsed = workoutSnapshotSchema.parse(JSON.parse(JSON.stringify(populated)));

    expect(parsed.exerciseNames[0]?.takesLoad).toBe(true);
    expect(parsed.exerciseNames[0]?.details).toEqual({
      description: null,
      instructions: "Brace and sit down between your heels.\nDrive back up.",
      primaryMuscles: ["Quadriceps", "Gluteus Maximus"],
      secondaryMuscles: ["Adductor Magnus"],
      equipment: ["Barbell"],
    });
  });

  it("reads a snapshot cached before the load flag and details as no question and no details", () => {
    const [name] = populated.exerciseNames;
    if (!name) throw new Error("fixture has no exercise name");
    const { takesLoad: _load, details: _details, ...nameWithout } = name;
    const cached: unknown = { ...populated, exerciseNames: [nameWithout] };

    const parsed = workoutSnapshotSchema.safeParse(cached);

    expect(parsed.success).toBe(true);
    // Absent, never false or empty: an old cache cannot say, and the logger
    // reads absence as "do not ask" and the details sheet as "nothing to show".
    expect(parsed.data?.exerciseNames[0]?.takesLoad).toBeUndefined();
    expect(parsed.data?.exerciseNames[0]?.details).toBeUndefined();
  });

  it("reads details cached before they carried steps as having none", () => {
    const [name] = populated.exerciseNames;
    if (!name?.details) throw new Error("fixture has no details");
    const { instructions: _steps, ...detailsWithout } = name.details;
    const cached: unknown = {
      ...populated,
      exerciseNames: [{ ...name, details: detailsWithout }],
    };

    const parsed = workoutSnapshotSchema.safeParse(cached);

    expect(parsed.success).toBe(true);
    expect(parsed.data?.exerciseNames[0]?.details?.instructions).toBeUndefined();
    expect(parsed.data?.exerciseNames[0]?.details?.equipment).toEqual(["Barbell"]);
  });

  it("carries when an exercise was substituted and reads an older cache as not saying", () => {
    const session = populated.activeSession!;
    const [log] = session.exerciseLogs;
    if (!log) throw new Error("fixture has no exercise log");

    const fresh = workoutSnapshotSchema.parse(JSON.parse(JSON.stringify(populated)));
    expect(fresh.activeSession?.exerciseLogs[0]?.substitutedAt).toBe(
      "2026-08-25T17:03:00.000Z",
    );

    const { substitutedAt: _omitted, ...logWithout } = log;
    const cached: unknown = {
      ...populated,
      activeSession: { ...session, exerciseLogs: [logWithout] },
    };
    const parsed = workoutSnapshotSchema.safeParse(cached);

    expect(parsed.success).toBe(true);
    // Absent: the logger reads a substituted log with no moment as swapped
    // before every tick, so nothing ticked on the old exercise carries.
    expect(parsed.data?.activeSession?.exerciseLogs[0]?.substitutedAt).toBeUndefined();
    expect(parsed.data?.activeSession?.exerciseLogs[0]?.substituted).toBe(true);
  });

  it("keeps the details to text, dropping anything else a newer server adds", () => {
    const [name] = populated.exerciseNames;
    if (!name) throw new Error("fixture has no exercise name");
    const cached: unknown = {
      ...populated,
      exerciseNames: [
        {
          ...name,
          details: { ...name.details, mediaUrl: "https://example.test/clip.mp4" },
        },
      ],
    };

    const parsed = workoutSnapshotSchema.parse(cached);

    expect(Object.keys(parsed.exerciseNames[0]?.details ?? {}).sort()).toEqual([
      "description",
      "equipment",
      "instructions",
      "primaryMuscles",
      "secondaryMuscles",
    ]);
  });

  it("rejects a numeric sent as a number rather than as Postgres text", () => {
    // Guards the deliberate choice in the schema. `numeric` arrives as text so
    // that a load the user typed as 52.50 reads back as 52.50 and not 52.5.
    const parsed = workoutSnapshotSchema.safeParse({
      ...populated,
      exerciseNames: [{ id: populated.exerciseNames[0]?.id, name: 5, modality: "x" }],
    });

    expect(parsed.success).toBe(false);
  });

  it.each([
    ["an unknown kind", { kind: "unknown_kind" }],
    ["an unknown policy", { policy: "unknown_policy" }],
    // The template comes first; a number there has nothing to render.
    ["a why whose template is not a string", { why: [42, "lb", 6] }],
    ["a why argument that is neither string nor number", { why: ["{0}", { n: 1 }] }],
  ])("rejects a prescription with %s", (_label, patch) => {
    const planned = populated.todayPlan!.plannedExercises[0]!;
    const parsed = workoutSnapshotSchema.safeParse({
      ...populated,
      todayPlan: {
        ...populated.todayPlan,
        plannedExercises: [
          { ...planned, prescription: { ...planned.prescription, ...patch } },
        ],
      },
    });

    expect(parsed.success).toBe(false);
  });
});
