import { describe, expect, it } from "vitest";
import {
  groupHistory,
  prescribe,
  toGradingEntry,
  toLoggedEntry,
  type HistorySetRow,
} from "@/domain/progression/from-cyclefit";
import { sessionsFor, stallCount } from "@/domain/progression/next-prescription";
import { computeTrend } from "@/domain/metrics/trends";
import type { ExerciseTargetSnapshot } from "@/domain/workouts/exercise-target-snapshot";

const exerciseId = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
function snapshot(
  seconds = 45,
  sides: ("both" | "left" | "right")[] = ["both"],
): ExerciseTargetSnapshot {
  return {
    version: 1,
    exerciseId,
    plannedExerciseId: null,
    modality: "timed",
    manual: false,
    reason: null,
    previousSessionId: null,
    sets: sides.map((side) => ({
      setNumber: 1,
      side,
      isWarmup: false,
      values: {
        loadKg: null,
        addedLoadKg: null,
        assistedLoadKg: null,
        reps: null,
        durationSeconds: seconds,
        distanceM: null,
        speedKmh: null,
        inclinePct: null,
        rir: null,
        rpe: null,
      },
      sources: {
        loadKg: "unknown",
        addedLoadKg: "unknown",
        assistedLoadKg: "unknown",
        reps: "unknown",
        durationSeconds: "progression",
        distanceM: "unknown",
        speedKmh: "unknown",
        inclinePct: "unknown",
        rir: "unknown",
        rpe: "unknown",
      },
    })),
  };
}
function row(overrides: Partial<HistorySetRow> = {}): HistorySetRow {
  return {
    exerciseId,
    exerciseLogId: "log1",
    sessionId: "s1",
    startedAt: "2026-09-01T10:00:00Z",
    setNumber: 1,
    side: "both",
    isWarmup: false,
    completed: true,
    loadKg: null,
    addedLoadKg: null,
    assistedLoadKg: null,
    reps: null,
    durationSeconds: 45,
    painFlag: false,
    targetSnapshot: snapshot(),
    ...overrides,
  };
}
const history = (rows: HistorySetRow[]) => groupHistory(rows).get(exerciseId)!;
const plan = {
  sets: 1,
  repMin: null,
  repMax: null,
  targetDurationSeconds: 45,
  progressionStrategy: "time_progression",
};
const facts = { modality: "timed" as const, targetMuscleSlugs: [] };

describe("captured target grading", () => {
  it("advances 45 → 50 → 55 with an unchanged plan and preserves the captured goal after plan edits", () => {
    const first = history([row()]);
    expect(
      prescribe({ planned: plan, facts, sessions: first, unit: "kg" }).seconds,
    ).toBe(50);
    const sessions = history([
      row(),
      row({
        sessionId: "s2",
        startedAt: "2026-09-03T10:00:00Z",
        targetSnapshot: snapshot(50),
        durationSeconds: 50,
      }),
    ]);
    expect(prescribe({ planned: plan, facts, sessions, unit: "kg" }).seconds).toBe(55);
    expect(
      prescribe({
        planned: { ...plan, targetDurationSeconds: 90 },
        facts,
        sessions,
        unit: "kg",
      }).seconds,
    ).toBe(55);
  });
  it("counts a removed target even when every actual row was deleted", () => {
    const session = history([
      row({ setNumber: 0, completed: false, durationSeconds: null }),
    ])[0]!;
    expect(toLoggedEntry(session, "kg").sets).toEqual([]);
    const graded = sessionsFor([toGradingEntry(session, "kg")]);
    expect(graded).toHaveLength(1);
    expect(graded[0]?.ok).toBe(false);
    expect(stallCount(graded)).toBe(1);
  });
  it("sums repeated slots and never lets extras satisfy another slot's missing set", () => {
    const session = history([
      row(),
      row({ setNumber: 2 }),
      row({ exerciseLogId: "log2", setNumber: 0, completed: false }),
    ])[0]!;
    const entry = toGradingEntry(session, "kg");
    expect(entry.target?.sets).toBe(2);
    expect(entry.sets.map((set) => set.done)).toEqual([true, false]);
    expect(sessionsFor([entry])[0]?.ok).toBe(false);
  });
  it("requires both unilateral sides under the same prescribed set number", () => {
    const targetSnapshot = snapshot(45, ["left", "right"]);
    const left = row({ side: "left", targetSnapshot });
    const wrongRight = row({ setNumber: 2, side: "right", targetSnapshot });
    expect(
      sessionsFor([toGradingEntry(history([left, wrongRight])[0]!, "kg")])[0]?.ok,
    ).toBe(false);
    const entry = toGradingEntry(
      history([left, row({ side: "right", targetSnapshot })])[0]!,
      "kg",
    );
    expect(entry.target?.sets).toBe(1);
    expect(sessionsFor([entry])[0]?.ok).toBe(true);
  });
  it("mixed, manual and inherited cohorts neither grade nor bridge a miss streak", () => {
    for (const targetSnapshot of [
      { ...snapshot(), manual: true },
      { ...snapshot(), exerciseId: otherId },
      {
        ...snapshot(),
        sets: [...snapshot().sets, { ...snapshot(50).sets[0]!, setNumber: 2 }],
      },
    ]) {
      const sessions = history([
        row({ durationSeconds: 40 }),
        row({ sessionId: "s2", startedAt: "2026-09-02T10:00:00Z", targetSnapshot }),
        row({
          sessionId: "s3",
          startedAt: "2026-09-03T10:00:00Z",
          durationSeconds: 40,
        }),
      ]);
      const entries = sessions.map((session) => toGradingEntry(session, "kg"));
      expect(entries[1]?.evaluation).toBe("non-evaluable");
      expect(stallCount(sessionsFor(entries))).toBe(1);
      expect(
        prescribe({ planned: plan, facts, sessions: sessions.slice(0, 2), unit: "kg" }),
      ).toMatchObject({ kind: "hold" });
    }
  });
  it("distinguishes unknown legacy history from invalid captured evidence", () => {
    expect(
      toGradingEntry(history([row({ targetSnapshot: null })])[0]!, "kg").evaluation,
    ).toBe("legacy-unknown");
    expect(
      toGradingEntry(history([row({ targetSnapshot: { version: 99 } })])[0]!, "kg")
        .evaluation,
    ).toBe("non-evaluable");
  });
  it("retains bonus actuals for trends while excluding them from target grading", () => {
    const sessions = history([
      row(),
      row({ sessionId: "s2", startedAt: "2026-09-02T10:00:00Z" }),
      row({
        sessionId: "s2",
        startedAt: "2026-09-02T10:00:00Z",
        setNumber: 2,
        durationSeconds: 90,
      }),
    ]);
    expect(toGradingEntry(sessions[1]!, "kg").sets).toHaveLength(1);
    expect(toLoggedEntry(sessions[1]!, "kg").sets).toHaveLength(2);
    expect(computeTrend("timed", sessions)).toMatchObject({ first: 45, last: 90 });
  });
});

describe("a captured workout with nothing ticked", () => {
  const strength = (
    loadKg: number | null,
    extra: Partial<ExerciseTargetSnapshot["sets"][number]["values"]> = {},
    modality = "strength",
  ): ExerciseTargetSnapshot => ({
    ...snapshot(),
    modality,
    sets: [1, 2, 3].map((setNumber) => ({
      ...snapshot().sets[0]!,
      setNumber,
      values: {
        ...snapshot().sets[0]!.values,
        loadKg,
        reps: 5,
        durationSeconds: null,
        ...extra,
      },
      sources: {
        ...snapshot().sets[0]!.sources,
        loadKg: loadKg === null ? "unknown" : "plan",
        reps: "plan",
        durationSeconds: "unknown",
        ...Object.fromEntries(Object.keys(extra).map((key) => [key, "progression"])),
      },
    })),
  });
  const untouched = (
    loadKg: number | null,
    extra: Partial<ExerciseTargetSnapshot["sets"][number]["values"]> = {},
    modality = "strength",
  ) =>
    history(
      [1, 2, 3].map((setNumber) =>
        row({
          setNumber,
          completed: false,
          durationSeconds: null,
          targetSnapshot: strength(loadKg, extra, modality),
        }),
      ),
    );
  const strengthPlan = {
    sets: 3,
    repMin: 5,
    repMax: 5,
    targetDurationSeconds: null,
    progressionStrategy: "linear",
  };
  const strengthFacts = { modality: "strength" as const, targetMuscleSlugs: [] };

  it("reads the load the sets were asked for, so a loaded lift is not bodyweight", () => {
    const [session] = untouched(60);
    expect(sessionsFor([toGradingEntry(session!, "kg")])[0]?.weight).toBe(60);
    const next = prescribe({
      planned: strengthPlan,
      facts: strengthFacts,
      sessions: untouched(60),
      unit: "kg",
    });
    expect(next).toMatchObject({ kind: "hold", weight: 60 });
    expect(next.why?.[0]).not.toMatch(/Bodyweight/);
  });

  it("reads a progression load once, though the capture fills two fields with it", () => {
    // resolveDisplayedTargets puts the progression weight in both loadKg and
    // addedLoadKg; the row shows one of them.
    const [session] = untouched(60, { addedLoadKg: 60 });
    expect(sessionsFor([toGradingEntry(session!, "kg")])[0]?.weight).toBe(60);
    const next = prescribe({
      planned: strengthPlan,
      facts: strengthFacts,
      sessions: untouched(60, { addedLoadKg: 60 }),
      unit: "kg",
    });
    expect(next).toMatchObject({ kind: "hold", weight: 60 });
  });

  it("reads a belt's added load for a bodyweight movement, not the other field", () => {
    const [session] = untouched(20, { addedLoadKg: 20 }, "bodyweight");
    expect(sessionsFor([toGradingEntry(session!, "kg")])[0]?.weight).toBe(20);
  });

  it("reads an assisted movement as help taken off, never as a load", () => {
    const [session] = untouched(30, { assistedLoadKg: 25 }, "bodyweight");
    expect(
      sessionsFor([toGradingEntry(session!, "kg")])[0]?.weight,
    ).toBeLessThanOrEqual(0);
  });

  it("still calls a lift that was never loaded bodyweight", () => {
    const next = prescribe({
      planned: strengthPlan,
      facts: strengthFacts,
      sessions: untouched(null),
      unit: "kg",
    });
    expect(next).toMatchObject({ kind: "hold", weight: 0 });
    expect(next.why?.[0]).toMatch(/^Bodyweight/);
  });
});
