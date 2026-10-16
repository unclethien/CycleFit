import { describe, expect, it } from "vitest";

import { cyclePlanSchema, emptyCyclePlan } from "@/lib/cycles/plan-input";
import { relayWeekByWeekday } from "@/lib/cycles/relay-week";

const GROUP = "01936b3c-0000-7000-8000-0000000000b1";
const PLANNED = "01936b3c-0000-7000-8000-0000000000d1";
const SQUAT = "01936b3c-0000-7000-8000-0000000000a1";

let minted = 0;
function mintId(): string {
  minted += 1;
  return `01936b3c-0000-7000-8000-${String(minted).padStart(12, "0")}`;
}

/** A twelve-day Wednesday plan whose Monday (offset 5) carries a grouped squat. */
function wednesdayPlan() {
  const plan = emptyCyclePlan("2026-09-02", 12);
  plan.days[5] = {
    ...plan.days[5]!,
    name: "Mon",
    groups: [
      { id: GROUP, kind: "superset", label: "A", rounds: 3, restSecondsAfter: 90 },
    ],
    exercises: [
      {
        ...cyclePlanSchema.shape.days.element.parse({
          dayOffset: 5,
          exercises: [{ id: PLANNED, exerciseId: SQUAT }],
        }).exercises[0]!,
        groupId: GROUP,
      },
    ],
  };
  return plan;
}

describe("relayWeekByWeekday", () => {
  it("lays the last full week onto the new dates by weekday", () => {
    const days = relayWeekByWeekday(
      wednesdayPlan().days,
      "2026-09-02",
      "2026-09-04",
      17,
      mintId,
    );

    expect(days.map((day) => day.dayOffset)).toEqual([...Array(17).keys()]);
    // Friday 4 September: the Mondays are offsets 3 and 10.
    expect(days[3]?.name).toBe("Mon");
    expect(days[10]?.name).toBe("Mon");
  });

  it("lays a Wednesday start's nineteen days from the last full week", () => {
    const days = relayWeekByWeekday(
      wednesdayPlan().days,
      "2026-09-02",
      "2026-09-09",
      19,
      mintId,
    );

    expect(days.map((day) => day.dayOffset)).toEqual([...Array(19).keys()]);
    // Wednesday 9 September: the Mondays are offsets 5 and 12.
    expect(days[5]?.name).toBe("Mon");
    expect(days[12]?.name).toBe("Mon");
    expect(
      cyclePlanSchema.safeParse({ startsOn: "2026-09-09", goal: null, days }).success,
    ).toBe(true);
  });

  it("keeps the first copy's ids and re-keys later copies with their groups", () => {
    const days = relayWeekByWeekday(
      wednesdayPlan().days,
      "2026-09-02",
      "2026-09-04",
      17,
      mintId,
    );
    const [first, second] = [days[3], days[10]];

    expect(first?.groups?.[0]?.id).toBe(GROUP);
    expect(first?.exercises?.[0]?.id).toBe(PLANNED);
    expect(second?.groups?.[0]?.id).not.toBe(GROUP);
    expect(second?.exercises?.[0]?.id).not.toBe(PLANNED);
    expect(second?.exercises?.[0]?.groupId).toBe(second?.groups?.[0]?.id);
    expect(
      cyclePlanSchema.safeParse({ startsOn: "2026-09-04", goal: null, days }).success,
    ).toBe(true);
  });
});
