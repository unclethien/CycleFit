import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PlanCandidate, PlannerProfile } from "@/domain/planning/contract";
import { templateFirstCycle } from "@/domain/planning/template-first-cycle";
import {
  generateFirstCycle,
  TemplateRejectedError,
} from "@/server/services/first-cycle-generation";
import type { PlanningContext } from "@/server/services/planning-context";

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
}));
vi.mock("@/server/env", () => ({ env: { DEFAULT_TIMEZONE: "UTC" } }));
vi.mock("@/server/services/planning-context", () => ({
  loadPlanningContext: stubs.load,
}));
vi.mock("@/server/ai/gateway", () => ({ getAiGateway: stubs.gateway }));
vi.mock("@/server/repositories/plan-drafts", () => ({
  findGeneratedDraftCycle: stubs.waiting,
  insertDraft: stubs.insert,
  supersede: stubs.supersede,
}));
vi.mock("@/server/repositories/cycle-editor", () => ({
  createCycle: stubs.create,
  isFirstCycle: stubs.first,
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
  stubs.waiting.mockResolvedValue(null);
  stubs.insert.mockResolvedValue("draft-id");
  stubs.create.mockResolvedValue("cycle-id");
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
