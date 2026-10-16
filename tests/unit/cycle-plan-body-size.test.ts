import { describe, expect, it, vi } from "vitest";
import { uuidv7 } from "uuidv7";

import {
  cyclePlanSchema,
  MAX_CYCLE_PLAN_BODY_BYTES,
  MAX_NOTE_LENGTH,
  type CyclePlan,
} from "@/lib/cycles/plan-input";
vi.mock("@/server/env", () => ({ env: { TRUSTED_PROXY_HOPS: 0 } }));
import { MAX_JSON_BODY_BYTES } from "@/server/http/request";

/**
 * The biggest plan the editor sends, against the cap its save routes read under.
 *
 * A Wednesday start gives a first cycle of nineteen days. The heaviest plan the
 * planner or a person writes for it trains every day: trainer-style days of
 * seven exercises, each with four individually written sets, a superset, and
 * notes at a realistic length. The body is serialised the way the editor
 * serialises it (`JSON.stringify` of the validated plan) with real uuid ids.
 */

const DAYS = 19;
const EXERCISES_PER_DAY = 7;
const SETS = 4;
const NOTE = "Control the lowering for three seconds, pause at the bottom, ".repeat(3);

function heaviestPlan(): CyclePlan {
  const plan = {
    startsOn: "2026-09-30",
    goal: NOTE.slice(0, 150),
    days: Array.from({ length: DAYS }, (_unused, dayOffset) => {
      const groupId = uuidv7();
      return {
        dayOffset,
        name: `Lower body strength and hypertrophy ${String(dayOffset + 1)}`,
        isRest: false,
        estimatedMinutes: 75,
        notes: NOTE.slice(0, 150),
        groups: [
          {
            id: groupId,
            kind: "superset",
            label: "A",
            rounds: 4,
            restSecondsAfter: 90,
          },
        ],
        exercises: Array.from({ length: EXERCISES_PER_DAY }, (_ignored, index) => ({
          id: uuidv7(),
          exerciseId: uuidv7(),
          groupId: index < 2 ? groupId : null,
          sets: SETS,
          plannedSets: {
            version: 1,
            items: Array.from({ length: SETS }, (_set, setIndex) => ({
              setNumber: setIndex + 1,
              role: setIndex === 0 ? "warmup" : "working",
              reps: 8 + setIndex,
              durationSeconds: null,
              tempo: "3010",
            })),
          },
          repMin: 8,
          repMax: 12,
          targetLoadKg: 102.5,
          targetAssistedLoadKg: null,
          targetRir: 2,
          targetRpe: 8,
          targetDurationSeconds: null,
          targetDistanceM: null,
          restSeconds: 150,
          progressionStrategy: "manual",
          trainingMaxKg: null,
          percentOfMax: null,
          sourceType: "established",
          note: NOTE.slice(0, 150),
        })),
      };
    }),
  };

  return cyclePlanSchema.parse(plan);
}

describe("the largest generated 19-day plan", () => {
  it("fits the body cap of the cycle save routes with room to spare", () => {
    const plan = heaviestPlan();
    expect(plan.days).toHaveLength(DAYS);
    expect(NOTE.slice(0, 150).length).toBeLessThanOrEqual(MAX_NOTE_LENGTH);

    const bytes = new TextEncoder().encode(JSON.stringify(plan)).length;
    expect(MAX_CYCLE_PLAN_BODY_BYTES).toBeGreaterThan(MAX_JSON_BODY_BYTES);
    // Clear headroom: half again as much would still be accepted.
    expect(bytes * 1.5).toBeLessThan(MAX_CYCLE_PLAN_BODY_BYTES);
  });
});
