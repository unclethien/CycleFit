import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PlanCandidate, PlannerProfile } from "@/domain/planning/contract";
import {
  TEMPLATE_BUCKETS,
  slugsForBucket,
  type TemplateBucket,
} from "@/domain/planning/pattern-slugs";
import { templateFirstCycle } from "@/domain/planning/template-first-cycle";
import { estimateDayMinutes } from "@/domain/planning/estimate-duration";
import { budgetFloorMinutes, timedDay } from "@/domain/planning/fill-to-budget";
import type { PlanDraftDay, PlanDraftExercise } from "@/domain/planning/contract";
import {
  askThePlanner,
  generateFirstCycle,
  TemplateRejectedError,
} from "@/server/services/first-cycle-generation";
import { PlannerBusyError } from "@/server/repositories/ai-runs";
import { PlannerContractError } from "@/server/ai/gateway/types";
import type { PlanningContext } from "@/server/services/planning-context";
import type * as SeedModule from "@/server/services/seed-starting-loads";
import type * as SessionReadsModule from "@/server/repositories/session-reads";
import { catalogPool } from "../fixtures/catalog-pool";

const stubs = vi.hoisted(() => ({
  load: vi.fn(),
  gateway: vi.fn(),
  active: vi.fn(),
  waiting: vi.fn(),
  insert: vi.fn(),
  create: vi.fn(),
  first: vi.fn(),
  supersede: vi.fn(),
  transaction: vi.fn(),
  seed: vi.fn(),
  earlier: vi.fn(),
  lock: vi.fn(),
  lockCycle: vi.fn(),
  deleted: vi.fn(),
}));
vi.mock("@/server/env", () => ({ env: { DEFAULT_TIMEZONE: "UTC" } }));
vi.mock("@/server/services/planning-context", () => ({
  loadPlanningContext: stubs.load,
}));
vi.mock("@/server/ai/gateway", () => ({ getAiGateway: stubs.gateway }));
vi.mock("@/server/repositories/plan-drafts", () => ({
  findGeneratedDraftCycle: stubs.waiting,
  insertDraft: stubs.insert,
  lockDraftCycle: stubs.lockCycle,
  supersede: stubs.supersede,
}));
vi.mock("@/server/repositories/ai-runs", () => ({
  PlannerBusyError: class PlannerBusyError extends Error {},
  findPlannerRunByRequestId: stubs.earlier,
  lockPlanner: stubs.lock,
}));
vi.mock("@/server/repositories/cycle-editor", () => ({
  createCycle: stubs.create,
  isFirstCycle: stubs.first,
}));
vi.mock("@/server/services/seed-starting-loads", async (importOriginal) => ({
  ...(await importOriginal<typeof SeedModule>()),
  seedStartingLoads: stubs.seed,
}));
// No finished session flagged pain, so no draft here carries the pain warning.
vi.mock("@/server/repositories/session-reads", async (importOriginal) => ({
  ...(await importOriginal<typeof SessionReadsModule>()),
  findPainFlagRows: () => Promise.resolve([]),
}));
vi.mock("@/server/db/client", () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: stubs.active }) }) }),
    transaction: stubs.transaction,
  },
}));

const PROFILE: PlannerProfile = {
  goal: "Strength",
  experience: "beginner",
  availableDays: [1, 3, 5],
  workoutsPerWeek: 2,
  maxWorkoutMinutes: 60,
  effortScale: "rir",
  noveltyPreference: "balanced",
  unitSystem: "metric",
  restrictions: [],
};
const BENCH: PlanCandidate = {
  exerciseId: "00000000-0000-4000-8000-000000000001",
  name: "Bench press",
  modality: "strength",
  laterality: "bilateral",
  difficulty: "beginner",
  patternSlug: "horizontal-push",
  equipmentSlug: "barbell",
};
function planning(candidates: PlanCandidate[] = [BENCH]): PlanningContext {
  return {
    profile: { ...PROFILE },
    timeZone: "UTC",
    pool: {
      candidates,
      equipmentSlugs: ["barbell"],
      restrictions: [],
      restrictedExerciseIds: [],
    },
    gates: {
      profile: { ...PROFILE },
      candidatesById: new Map(
        candidates.map((candidate) => [candidate.exerciseId, candidate]),
      ),
      userEquipmentSlugs: new Set(["barbell"]),
      restrictedPatternSlugs: new Set(),
      restrictedExerciseIds: new Set(),
    },
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  stubs.load.mockResolvedValue(planning());
  stubs.gateway.mockReturnValue(null);
  stubs.active.mockResolvedValue([]);
  stubs.seed.mockResolvedValue([]);
  stubs.waiting.mockResolvedValue(null);
  stubs.insert.mockResolvedValue("draft-id");
  stubs.create.mockResolvedValue("cycle-id");
  stubs.earlier.mockResolvedValue(null);
  stubs.lock.mockResolvedValue(undefined);
  stubs.lockCycle.mockResolvedValue(true);
  stubs.supersede.mockResolvedValue(true);
  stubs.deleted.mockResolvedValue(undefined);
  const tx = {
    select: () => ({ from: () => ({ where: () => ({ limit: stubs.active }) }) }),
    delete: () => ({ where: stubs.deleted }),
  };
  stubs.transaction.mockImplementation(async (run: (tx: unknown) => unknown) =>
    run(tx),
  );
  // Fourteen days whatever weekday the suite runs on; the first-cycle length
  // has its own tests below.
  stubs.first.mockResolvedValue(false);
});

describe("first-cycle frequency generation", () => {
  it.each([null, undefined])(
    "resolves frequency %s to every distinct available day for new AI and fallback plans",
    async (workoutsPerWeek) => {
      const context = planning();
      context.profile = { ...PROFILE, availableDays: [1, 1, 3, 5], workoutsPerWeek };
      context.gates.profile = context.profile;
      stubs.load.mockResolvedValue(context);
      const model = vi.fn(
        async (input: { startsOn: string; profile: PlannerProfile }) => {
          expect(input.profile.workoutsPerWeek).toBe(3);
          // Return a valid two-session plan: only the resolved count gate can reject it.
          const payload = templateFirstCycle(
            { ...input.profile, workoutsPerWeek: 2 },
            [BENCH],
            input.startsOn,
          );
          return { outcome: "ok", runId: "run-id", data: payload };
        },
      );
      stubs.gateway.mockReturnValue({ generateWorkoutPlan: model });
      expect(await generateFirstCycle("user-id")).toMatchObject({
        ok: true,
        source: "deterministic",
      });
      expect(stubs.insert.mock.calls[0]![0]).toMatchObject({
        status: "invalid",
        validationErrors: expect.arrayContaining([
          expect.objectContaining({ gate: 2 }),
        ]),
      });
      const payload = stubs.insert.mock.calls[1]![0].payload;
      for (const week of [0, 1]) {
        expect(
          payload.days.filter(
            (day: { isRest: boolean; dayOffset: number }) =>
              !day.isRest && Math.floor(day.dayOffset / 7) === week,
          ),
        ).toHaveLength(3);
      }
      expect(context.profile.workoutsPerWeek).toBe(workoutsPerWeek);
      expect(context.gates.profile.workoutsPerWeek).toBe(workoutsPerWeek);
    },
  );

  it.each([null, undefined])(
    "refuses an unfillable default frequency %s without storing an all-rest cycle",
    async (workoutsPerWeek) => {
      const context = planning([]);
      context.profile.workoutsPerWeek = workoutsPerWeek;
      context.gates.profile.workoutsPerWeek = workoutsPerWeek;
      stubs.load.mockResolvedValue(context);
      expect(await generateFirstCycle("user-id")).toMatchObject({
        ok: false,
        reason: "unsupported_schedule",
        message: expect.stringContaining("3 workouts per week"),
      });
      expect(stubs.insert).not.toHaveBeenCalled();
      expect(stubs.create).not.toHaveBeenCalled();
    },
  );

  it("writes an exact-frequency fallback when AI is disabled", async () => {
    expect(await generateFirstCycle("user-id")).toMatchObject({
      ok: true,
      existing: false,
      source: "deterministic",
    });
    const payload = stubs.insert.mock.calls[0]![0].payload;
    expect(payload.days.filter((day: { isRest: boolean }) => !day.isRest)).toHaveLength(
      4,
    );
  });

  it("seeds the template plan's empty loads, remembers where they came from and stores the source on the rows", async () => {
    stubs.seed.mockImplementation(
      async (_userId: string, days: { dayOffset: number; isRest: boolean }[]) => {
        const first = days.find((day) => !day.isRest)!;
        return [
          {
            dayOffset: first.dayOffset,
            exerciseId: BENCH.exerciseId,
            loadKg: 62.5,
            source: "same_day",
            sessions: 3,
          },
        ];
      },
    );

    expect(await generateFirstCycle("user-id")).toMatchObject({ ok: true });

    const payload = stubs.insert.mock.calls[0]![0].payload;
    expect(payload.startingLoads).toEqual([
      expect.objectContaining({ exerciseId: BENCH.exerciseId, loadKg: 62.5 }),
    ]);
    const seededDay = payload.days.find(
      (day: { dayOffset: number }) =>
        day.dayOffset === payload.startingLoads[0].dayOffset,
    );
    expect(seededDay.exercises[0].targetLoadKg).toBe(62.5);

    const plan = stubs.create.mock.calls[0]![1] as {
      days: {
        dayOffset: number;
        exercises: { targetLoadKg: number | null; targetLoadSource?: string }[];
      }[];
    };
    const stored = plan.days.find(
      (day) => day.dayOffset === payload.startingLoads[0].dayOffset,
    )!;
    expect(stored.exercises[0]).toMatchObject({
      targetLoadKg: 62.5,
      targetLoadSource: "seeded_same_day",
    });
    // Every other row stays as the planner left it: no load, no source.
    const others = plan.days
      .flatMap((day) => day.exercises)
      .filter((exercise) => exercise !== stored.exercises[0]);
    expect(others.every((exercise) => exercise.targetLoadKg === null)).toBe(true);
    expect(others.every((exercise) => exercise.targetLoadSource === undefined)).toBe(
      true,
    );
  });

  it("keeps the unseeded plan when the gates refuse a seeded load", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    // A load beyond the plan schema's ceiling stands in for any seed gate 8 or 7 refuses.
    stubs.seed.mockImplementation(
      async (_userId: string, days: { dayOffset: number; isRest: boolean }[]) => [
        {
          dayOffset: days.find((day) => !day.isRest)!.dayOffset,
          exerciseId: BENCH.exerciseId,
          loadKg: 99_999,
          source: "any_day",
          sessions: 1,
        },
      ],
    );

    expect(await generateFirstCycle("user-id")).toMatchObject({ ok: true });

    expect(stubs.insert.mock.calls[0]![0].payload.startingLoads).toBeUndefined();
    const plan = stubs.create.mock.calls[0]![1] as {
      days: { exercises: { targetLoadKg: number | null }[] }[];
    };
    expect(
      plan.days
        .flatMap((day) => day.exercises)
        .every((exercise) => exercise.targetLoadKg === null),
    ).toBe(true);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("keeps the unseeded plan when seeding itself fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    stubs.seed.mockRejectedValue(new Error("history query failed"));

    expect(await generateFirstCycle("user-id")).toMatchObject({ ok: true });

    expect(stubs.insert.mock.calls[0]![0].payload.startingLoads).toBeUndefined();
    expect(stubs.create).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("returns an actionable unsupported schedule without replacing the waiting draft", async () => {
    stubs.load.mockResolvedValue(planning([]));
    stubs.waiting.mockResolvedValue({
      cycleId: "waiting-id",
      planDraftId: "waiting-draft-id",
    });
    expect(await generateFirstCycle("user-id", { regenerate: true })).toEqual({
      ok: false,
      reason: "unsupported_schedule",
      message: expect.stringContaining("Settings"),
    });
    expect(stubs.insert).not.toHaveBeenCalled();
    expect(stubs.create).not.toHaveBeenCalled();
    expect(stubs.transaction).not.toHaveBeenCalled();
    expect(stubs.supersede).not.toHaveBeenCalled();
  });

  it("preserves genuine template gate errors as application failures", async () => {
    const context = planning();
    context.gates.userEquipmentSlugs = new Set();
    stubs.load.mockResolvedValue(context);
    await expect(generateFirstCycle("user-id")).rejects.toBeInstanceOf(
      TemplateRejectedError,
    );
    expect(stubs.create).not.toHaveBeenCalled();
  });

  it("rejects a wrong-frequency AI plan and generates an exact-frequency fallback", async () => {
    const model = vi.fn(async (input: { startsOn: string }) => {
      const payload = templateFirstCycle(PROFILE, [BENCH], input.startsOn);
      const day = payload.days.find((day) => !day.isRest)!;
      day.isRest = true;
      day.exercises = [];
      return { outcome: "ok", runId: "run-id", data: payload };
    });
    stubs.gateway.mockReturnValue({ generateWorkoutPlan: model });
    expect(await generateFirstCycle("user-id")).toMatchObject({
      ok: true,
      source: "deterministic",
    });
    expect(stubs.insert.mock.calls[0]![0]).toMatchObject({
      status: "invalid",
      validationErrors: expect.arrayContaining([expect.objectContaining({ gate: 2 })]),
    });
    expect(stubs.insert.mock.calls[1]![0]).toMatchObject({ status: "draft" });
  });

  describe("a first cycle ends on the first Sunday at least 13 days out", () => {
    beforeEach(() => {
      // A Saturday, so both starts below are within the thirty-day window.
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-09-26T12:00:00Z") });
      stubs.first.mockResolvedValue(true);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      ["2026-09-28", 14],
      ["2026-09-29", 13],
      ["2026-09-30", 19],
      ["2026-10-01", 18],
      ["2026-10-02", 17],
      ["2026-10-03", 16],
      ["2026-10-04", 15],
    ])("a template plan starting %s stores %i days", async (startsOn, dayCount) => {
      expect(await generateFirstCycle("user-id", { startsOn })).toMatchObject({
        ok: true,
        source: "deterministic",
      });
      const plan = stubs.create.mock.calls[0]![1] as {
        startsOn: string;
        days: { dayOffset: number; isRest: boolean }[];
      };
      expect(plan.startsOn).toBe(startsOn);
      expect(plan.days).toHaveLength(dayCount);
      expect(stubs.insert.mock.calls[0]![0].payload.days).toHaveLength(dayCount);
      // Mondays, Wednesdays and Fridays only, as the profile offers.
      for (const day of plan.days.filter((day) => !day.isRest)) {
        const weekday = new Date(`${startsOn}T00:00:00Z`);
        weekday.setUTCDate(weekday.getUTCDate() + day.dayOffset);
        expect([1, 3, 5]).toContain(weekday.getUTCDay());
      }
    });

    it("asks the model for the cycle's real length", async () => {
      const model = vi.fn(
        async (input: {
          startsOn: string;
          dayCount?: number;
          profile: PlannerProfile;
        }) => ({
          outcome: "ok",
          runId: "run-id",
          data: templateFirstCycle(
            input.profile,
            [BENCH],
            input.startsOn,
            input.dayCount,
          ),
        }),
      );
      stubs.gateway.mockReturnValue({ generateWorkoutPlan: model });
      expect(
        await generateFirstCycle("user-id", { startsOn: "2026-09-30" }),
      ).toMatchObject({ ok: true, source: "ai" });
      expect(model.mock.calls[0]![0]).toMatchObject({ dayCount: 19 });
      expect(stubs.create.mock.calls[0]![1].days).toHaveLength(19);
    });

    it("plans fourteen days once the user has finished a cycle", async () => {
      stubs.first.mockResolvedValue(false);
      await generateFirstCycle("user-id", { startsOn: "2026-09-30" });
      expect(stubs.create.mock.calls[0]![1].days).toHaveLength(14);
    });
  });

  it("leaves active cycles untouched even when the requested schedule is unsupported", async () => {
    stubs.load.mockResolvedValue(planning([]));
    stubs.active.mockResolvedValue([{ id: "active-id" }]);
    expect(await generateFirstCycle("user-id", { regenerate: true })).toEqual({
      ok: false,
      reason: "already_active",
    });
    expect(stubs.gateway).not.toHaveBeenCalled();
    expect(stubs.waiting).not.toHaveBeenCalled();
    expect(stubs.insert).not.toHaveBeenCalled();
    expect(stubs.create).not.toHaveBeenCalled();
    expect(stubs.transaction).not.toHaveBeenCalled();
  });
});

describe("a plan that opens with the session the lifter named", () => {
  // A Thursday; the plan opens the next day, a Friday, on five weekdays of training.
  const NOW = new Date("2026-10-15T10:00:00Z");
  const FRIDAY = "2026-10-16";
  const FIVE_DAYS = { availableDays: [1, 2, 3, 4, 5], workoutsPerWeek: 5 };

  let counter = 0;
  const POOL: PlanCandidate[] = TEMPLATE_BUCKETS.filter(
    (bucket): bucket is Exclude<TemplateBucket, "other"> => bucket !== "other",
  ).flatMap((bucket) =>
    slugsForBucket(bucket)
      .slice(0, 2)
      .flatMap((patternSlug) =>
        Array.from({ length: 3 }, (_unused, n) => {
          counter += 1;
          return {
            exerciseId: `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`,
            name: `${patternSlug} ${String(n)}`,
            modality: bucket === "core" ? "isometric" : "strength",
            laterality: "bilateral",
            difficulty: "beginner",
            patternSlug,
            equipmentSlug: "barbell",
          };
        }),
      ),
  );

  function splitPlanning(): PlanningContext {
    const context = planning(POOL);
    context.profile = { ...PROFILE, ...FIVE_DAYS };
    context.gates.profile = context.profile;
    return context;
  }

  type StoredDay = { dayOffset: number; name: string; isRest: boolean };
  const stored = () =>
    stubs.insert.mock.calls.at(-1)![0].payload as {
      days: StoredDay[];
      [key: string]: unknown;
    };
  const sessions = (days: StoredDay[]) =>
    days.filter((day) => !day.isRest).map((day) => day.name);

  beforeEach(() => {
    stubs.load.mockResolvedValue(splitPlanning());
    stubs.first.mockResolvedValue(true);
  });

  it("opens the standard plan with it and rotates the rest of the week", async () => {
    await generateFirstCycle("user-id", { startsOn: FRIDAY, now: NOW });
    const plain = stored().days;
    expect(sessions(plain).slice(0, 5)).toEqual([
      "Push",
      "Pull",
      "Legs",
      "Push",
      "Pull",
    ]);

    stubs.insert.mockClear();
    expect(
      await generateFirstCycle("user-id", {
        startsOn: FRIDAY,
        now: NOW,
        startWith: "Legs",
      }),
    ).toMatchObject({ ok: true, source: "deterministic" });

    const payload = stored();
    expect(sessions(payload.days).slice(0, 5)).toEqual([
      "Legs",
      "Push",
      "Pull",
      "Push",
      "Pull",
    ]);
    // The first training day on or after the start is the named one, rest days
    // are where they were, and the weeks after repeat the first.
    expect(payload.days.find((day) => !day.isRest)?.name).toBe("Legs");
    expect(payload.days.map((day) => day.isRest)).toEqual(
      plain.map((day) => day.isRest),
    );
    expect(payload.days).toHaveLength(17);
    expect(payload.days.slice(7, 14).map((day) => day.name)).toEqual(
      payload.days.slice(0, 7).map((day) => day.name),
    );
    expect(payload).not.toHaveProperty("startWithUnmet");
  });

  it("opens the model's plan with it, though the model wrote Push first", async () => {
    stubs.gateway.mockReturnValue({
      generateWorkoutPlan: vi.fn(
        async (input: {
          startsOn: string;
          dayCount: number;
          profile: PlannerProfile;
        }) => ({
          outcome: "ok",
          runId: "run-id",
          data: templateFirstCycle(input.profile, POOL, input.startsOn, input.dayCount),
        }),
      ),
    });

    expect(
      await generateFirstCycle("user-id", {
        startsOn: FRIDAY,
        now: NOW,
        startWith: "  lEGS ",
      }),
    ).toMatchObject({ ok: true, source: "ai" });

    expect(sessions(stored().days).slice(0, 3)).toEqual(["Legs", "Push", "Pull"]);
    expect(stored()).not.toHaveProperty("startWithUnmet");
  });

  it("seeds starting weights after the reorder, so seeding sees the final day names", async () => {
    stubs.seed.mockImplementation(async (_userId: string, days: StoredDay[]) => {
      expect(days.find((day) => !day.isRest)?.name).toBe("Legs");
      return [];
    });

    await generateFirstCycle("user-id", {
      startsOn: FRIDAY,
      now: NOW,
      startWith: "Legs",
    });

    expect(stubs.seed).toHaveBeenCalledOnce();
  });

  it("keeps the plan's order and records the miss when no day carries the name", async () => {
    const outcome = await generateFirstCycle("user-id", {
      startsOn: FRIDAY,
      now: NOW,
      startWith: "Arms",
    });

    expect(outcome).toMatchObject({
      ok: true,
      startWithUnmet: { requested: "Arms", actual: "Push" },
    });
    const payload = stored();
    expect(sessions(payload.days).slice(0, 3)).toEqual(["Push", "Pull", "Legs"]);
    expect(payload).toMatchObject({
      startWithUnmet: true,
      startWithRequested: "Arms",
      startWithActual: "Push",
    });
  });

  it("leaves the plan's order alone, and writes no field, when nothing was named", async () => {
    const outcome = await generateFirstCycle("user-id", { startsOn: FRIDAY, now: NOW });

    expect(outcome).not.toHaveProperty("startWithUnmet");
    expect(sessions(stored().days)[0]).toBe("Push");
    expect(stored()).not.toHaveProperty("startWithUnmet");
  });

  it("changes nothing when the named session already opens the plan", async () => {
    const outcome = await generateFirstCycle("user-id", {
      startsOn: FRIDAY,
      now: NOW,
      startWith: "push",
    });

    expect(outcome).not.toHaveProperty("startWithUnmet");
    expect(sessions(stored().days).slice(0, 3)).toEqual(["Push", "Pull", "Legs"]);
  });
});

describe("planning that is cut, repeated or raced", () => {
  it("falls back to the template when the gateway throws, and logs the fallback as an error", async () => {
    stubs.gateway.mockReturnValue({
      generateWorkoutPlan: vi.fn().mockRejectedValue(new Error("connection reset")),
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await generateFirstCycle("user-id")).toMatchObject({
      ok: true,
      source: "deterministic",
    });
    expect(stubs.create).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining("[planner-fallback]"),
      expect.any(Error),
    );
  });

  it.each([
    ["a TypeError", () => new TypeError("cannot read properties of undefined")],
    ["a ReferenceError", () => new ReferenceError("thing is not defined")],
    ["a RangeError", () => new RangeError("invalid array length")],
    [
      "the gateway's own contract error",
      () => new PlannerContractError("a cycleReviewId with no review block"),
    ],
  ])("does not hide %s behind the template", async (_name, make) => {
    const defect = make();
    stubs.gateway.mockReturnValue({
      generateWorkoutPlan: vi.fn().mockRejectedValue(defect),
    });

    await expect(generateFirstCycle("user-id")).rejects.toBe(defect);
    expect(stubs.create).not.toHaveBeenCalled();
    expect(stubs.insert).not.toHaveBeenCalled();
  });

  it("says planning is in progress when the planner is claimed by another request", async () => {
    stubs.gateway.mockReturnValue({
      generateWorkoutPlan: vi.fn().mockRejectedValue(new PlannerBusyError()),
    });

    expect(await generateFirstCycle("user-id")).toEqual({
      ok: false,
      reason: "planning_in_progress",
    });
    expect(stubs.insert).not.toHaveBeenCalled();
    expect(stubs.create).not.toHaveBeenCalled();
  });

  it("does not plan again for a request id whose run is still going", async () => {
    stubs.earlier.mockResolvedValue({ inFlight: true, wroteDraft: false });

    expect(await generateFirstCycle("user-id", { requestId: "req-1" })).toEqual({
      ok: false,
      reason: "planning_in_progress",
    });
    expect(stubs.gateway).not.toHaveBeenCalled();
    expect(stubs.insert).not.toHaveBeenCalled();
  });

  it("hands back the draft a finished request id already wrote instead of replacing it", async () => {
    stubs.earlier.mockResolvedValue({ inFlight: false, wroteDraft: true });
    stubs.waiting.mockResolvedValue({
      cycleId: "waiting-id",
      planDraftId: "waiting-draft-id",
    });

    expect(
      await generateFirstCycle("user-id", { regenerate: true, requestId: "req-1" }),
    ).toEqual({ ok: true, existing: true, cycleId: "waiting-id" });
    expect(stubs.supersede).not.toHaveBeenCalled();
    expect(stubs.insert).not.toHaveBeenCalled();
  });

  it("plans afresh for a request id whose earlier run ended without writing a draft", async () => {
    stubs.earlier.mockResolvedValue({ inFlight: false, wroteDraft: false });
    stubs.waiting.mockResolvedValue({
      cycleId: "waiting-id",
      planDraftId: "waiting-draft-id",
    });

    expect(
      await generateFirstCycle("user-id", { regenerate: true, requestId: "req-1" }),
    ).toMatchObject({ ok: true, existing: false });
    expect(stubs.supersede).toHaveBeenCalledOnce();
    expect(stubs.create).toHaveBeenCalledOnce();
  });

  it("keeps the previous draft when its cycle was decided or deleted before the commit", async () => {
    stubs.waiting.mockResolvedValue({
      cycleId: "waiting-id",
      planDraftId: "waiting-draft-id",
    });
    stubs.lockCycle.mockResolvedValue(false);

    expect(await generateFirstCycle("user-id", { regenerate: true })).toEqual({
      ok: false,
      reason: "draft_changed",
    });
    expect(stubs.lockCycle).toHaveBeenCalledWith(
      expect.anything(),
      "user-id",
      "waiting-id",
    );
    expect(stubs.supersede).not.toHaveBeenCalled();
    expect(stubs.create).not.toHaveBeenCalled();
  });

  it("keeps the previous draft when it was decided while the new plan was written", async () => {
    stubs.waiting
      .mockResolvedValueOnce({ cycleId: "waiting-id", planDraftId: "waiting-draft-id" })
      .mockResolvedValueOnce(null);

    expect(await generateFirstCycle("user-id", { regenerate: true })).toEqual({
      ok: false,
      reason: "draft_changed",
    });
    expect(stubs.supersede).not.toHaveBeenCalled();
    expect(stubs.deleted).not.toHaveBeenCalled();
    expect(stubs.insert).not.toHaveBeenCalled();
  });

  it("keeps the previous draft when it could no longer be superseded", async () => {
    stubs.waiting.mockResolvedValue({
      cycleId: "waiting-id",
      planDraftId: "waiting-draft-id",
    });
    stubs.supersede.mockResolvedValue(false);

    expect(await generateFirstCycle("user-id", { regenerate: true })).toEqual({
      ok: false,
      reason: "draft_changed",
    });
    expect(stubs.deleted).not.toHaveBeenCalled();
    expect(stubs.create).not.toHaveBeenCalled();
  });

  it("returns the draft a concurrent request wrote first rather than adding a second", async () => {
    stubs.waiting
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ cycleId: "other-id", planDraftId: "other-draft-id" });

    expect(await generateFirstCycle("user-id")).toEqual({
      ok: true,
      existing: true,
      cycleId: "other-id",
    });
    expect(stubs.insert).not.toHaveBeenCalled();
    expect(stubs.create).not.toHaveBeenCalled();
  });

  it("stops when a live cycle appeared while the plan was written", async () => {
    stubs.active.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: "active-id" }]);

    expect(await generateFirstCycle("user-id")).toEqual({
      ok: false,
      reason: "already_active",
    });
    expect(stubs.insert).not.toHaveBeenCalled();
  });
});

describe("the planner's coverage repair check", () => {
  const SESSION = 60;
  const STARTS_ON = "2026-09-07";
  const pool = catalogPool({ cardio: false });
  const split: PlannerProfile = {
    ...PROFILE,
    availableDays: [1, 2, 3, 4, 5, 6, 0],
    workoutsPerWeek: 5,
    maxWorkoutMinutes: SESSION,
    includeCardio: false,
  };

  /** A day of horizontal presses alone, as many as the session holds, so the fill adds nothing. */
  function chestOnly(day: PlanDraftDay): PlanDraftDay {
    const rowOf = (exerciseId: string): PlanDraftExercise => ({
      exerciseId,
      allowedActionId: null,
      sets: 4,
      repMin: 8,
      repMax: 10,
      targetDurationSeconds: null,
      targetRir: 2,
      targetRpe: null,
      restSeconds: 90,
      groupId: null,
      plannedSets: null,
      progressionStrategy: "double_progression",
      sourceType: "established",
      explanation: "Chest work for the day.",
    });
    let chest: PlanDraftDay = { ...day, groups: [], exercises: [] };
    for (const lift of pool.filter(
      (entry) => entry.patternSlug === "horizontal-push",
    )) {
      chest = { ...chest, exercises: [...chest.exercises, rowOf(lift.exerciseId)] };
      if (estimateDayMinutes(timedDay(chest, pool)) >= budgetFloorMinutes(SESSION))
        break;
    }
    return chest;
  }

  /** The check the planner hands the gateway for a request, as the gateway calls it. */
  async function checkFor(coverageOffsets: readonly number[]) {
    const context = planning(pool);
    context.profile = split;
    context.gates.profile = split;
    let check: ((week: unknown) => string[]) | undefined;
    stubs.gateway.mockReturnValue({
      generateWorkoutPlan: (input: { semanticIssues?: typeof check }) => {
        check = input.semanticIssues;
        return Promise.resolve({ outcome: "unavailable" });
      },
    });
    await askThePlanner({
      userId: "user-id",
      startsOn: STARTS_ON,
      dayCount: 14,
      planning: context,
      rewrite: true,
      coverageOffsets,
    });
    if (check === undefined) throw new Error("the planner passed no semantic check");
    return check;
  }

  const gappyCycle = () => {
    const cycle = templateFirstCycle(split, pool, STARTS_ON, 14);
    return {
      ...cycle,
      days: cycle.days.map((day) =>
        day.name === "Push" && !day.isRest ? chestOnly(day) : day,
      ),
    };
  };

  it("asks for a repair of an in-scope push day, though the same day out of scope warned first", async () => {
    const issues = (await checkFor([7, 8, 9, 10, 11, 12, 13]))(gappyCycle());

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/^Push is a push day with no shoulders or triceps/);
  });

  it("asks for nothing when the rewrite redraws no day", async () => {
    expect((await checkFor([]))(gappyCycle())).toEqual([]);
  });
});
