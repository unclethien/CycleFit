import { describe, expect, it } from "vitest";

import {
  formatSessionDate,
  formatSessionDuration,
  formatSessionTime,
  statusLabel,
} from "@/lib/workouts/session-display";
import { summarizeSet, summarizeWorkingSets } from "@/lib/workouts/set-summary";
import type { SummarizableSet } from "@/lib/workouts/set-summary";

/**
 * How a past workout reads.
 *
 * Two rules are worth pinning rather than eyeballing. A set is described by what
 * it recorded and never as weight × reps (PRODUCT_SPEC §9), so a plank and a
 * treadmill interval have to come out as sentences about duration and distance —
 * this is the one place the logger and history share that vocabulary, and a
 * divergence would mean two screens describing the same set differently.
 *
 * And a workout is dated in the zone it HAPPENED in, not the viewer's, because
 * `workout_sessions.timezone` is snapshotted at `start_session` for exactly that
 * reason. A Tuesday-evening session in Chicago must not re-read as Wednesday
 * because the phone is now in Berlin.
 */

function set(overrides: Partial<SummarizableSet> = {}): SummarizableSet {
  return {
    side: "both",
    isWarmup: false,
    loadKg: null,
    addedLoadKg: null,
    assistedLoadKg: null,
    bodyweightKg: null,
    reps: null,
    durationSeconds: null,
    distanceM: null,
    speedKmh: null,
    inclinePct: null,
    rir: null,
    rpe: null,
    effortScale: null,
    ...overrides,
  };
}

describe("summarizeSet", () => {
  it("describes a strength set by its reps and load", () => {
    // Stored kilograms, read back in the user's pounds.
    expect(summarizeSet(set({ reps: 5, loadKg: "100.00" }), "kg")).toBe(
      "5 reps · 100 kg",
    );
  });

  it("drops the trailing zeros a numeric column carries", () => {
    // `135.00 lb` reads as noise; the column's scale is not the user's business.
    expect(summarizeSet(set({ loadKg: "60.00" }), "kg")).toBe("60 kg");
  });

  it("describes a held position by its duration, not by an absent load", () => {
    /*
     * The case §9 exists for. A plank summarised as "— × —" tells the user
     * nothing about a minute they held, and this line is the only history some
     * screens show them.
     */
    expect(summarizeSet(set({ durationSeconds: 60 }), "lb")).toBe("60s");
  });

  it("describes a cardio set by all four of its measurements", () => {
    expect(
      summarizeSet(
        set({
          durationSeconds: 1200,
          distanceM: "3200",
          speedKmh: "9.6",
          inclinePct: "1.5",
        }),
        "lb",
      ),
    ).toBe("1200s · 3200 m · 9.6 km/h · 1.5%");
  });

  it("signs added and assisted load so the two cannot be confused", () => {
    // Added weight is carried; assistance is taken off. Rendering both bare
    // would make a banded pull-up read as a weighted one.
    expect(summarizeSet(set({ reps: 8, addedLoadKg: "10.00" }), "kg")).toBe(
      "8 reps · +10 kg",
    );
    expect(summarizeSet(set({ reps: 8, assistedLoadKg: "20.00" }), "kg")).toBe(
      "8 reps · −20 kg",
    );
  });

  it("includes snapshotted bodyweight and how the set felt", () => {
    expect(
      summarizeSet(
        set({
          reps: 8,
          bodyweightKg: "82.50",
          addedLoadKg: "10.00",
          rir: 2,
          effortScale: "rir",
        }),
        "kg",
      ),
    ).toBe("8 reps · +10 kg · bodyweight 82.5 kg · Right");
  });

  it("says Hard, Right or Easy for a rating on either scale", () => {
    const felt = (overrides: Partial<SummarizableSet>) =>
      summarizeSet(set({ reps: 5, ...overrides }), "kg");

    expect(felt({ rir: 0, effortScale: "rir" })).toBe("5 reps · Hard");
    expect(felt({ rir: 1, effortScale: "rir" })).toBe("5 reps · Hard");
    expect(felt({ rir: 2, effortScale: "rir" })).toBe("5 reps · Right");
    expect(felt({ rir: 3, effortScale: "rir" })).toBe("5 reps · Right");
    expect(felt({ rir: 4, effortScale: "rir" })).toBe("5 reps · Easy");
    // Old RPE history lands in the same words: RPE 9.5 is RIR 0.5, RPE 8 is RIR 2.
    expect(felt({ rpe: "9.5", effortScale: "rpe" })).toBe("5 reps · Hard");
    expect(felt({ rpe: "8.5", effortScale: "rpe" })).toBe("5 reps · Hard");
    expect(felt({ rpe: "8", effortScale: "rpe" })).toBe("5 reps · Right");
    expect(felt({ rpe: "6", effortScale: "rpe" })).toBe("5 reps · Easy");
  });

  it("says nothing about a set nobody rated", () => {
    expect(summarizeSet(set({ reps: 5 }), "kg")).toBe("5 reps");
  });

  it("prefixes a side so a unilateral pair is not two identical lines", () => {
    // A unilateral set is two rows sharing a set number (DATA_MODEL.md), and the
    // asymmetry between them is the thing the exercise exists to reveal.
    expect(summarizeSet(set({ side: "left", reps: 8 }), "kg")).toBe("L 8 reps");
    expect(summarizeSet(set({ side: "right", reps: 6 }), "kg")).toBe("R 6 reps");
  });

  it("says something rather than nothing for a set with no measurements", () => {
    expect(summarizeSet(set(), "kg")).toBe("—");
  });
});

describe("summarizeWorkingSets", () => {
  it("joins the working sets", () => {
    expect(
      summarizeWorkingSets(
        [set({ reps: 5, loadKg: "100.00" }), set({ reps: 4, loadKg: "100.00" })],
        "kg",
      ),
    ).toBe("5 reps · 100 kg, 4 reps · 100 kg");
  });

  it("leaves warm-ups out, because they are not what to compare against", () => {
    expect(
      summarizeWorkingSets(
        [
          set({ isWarmup: true, reps: 10, loadKg: "40.00" }),
          set({ reps: 5, loadKg: "100.00" }),
        ],
        "kg",
      ),
    ).toBe("5 reps · 100 kg");
  });

  it("says so when every set was a warm-up", () => {
    expect(summarizeWorkingSets([set({ isWarmup: true, reps: 10 })], "kg")).toBe(
      "no working sets recorded",
    );
  });

  it("says so for an exercise with no sets at all", () => {
    expect(summarizeWorkingSets([], "kg")).toBe("no working sets recorded");
  });
});

describe("statusLabel", () => {
  it("does not call a force-quit session active", () => {
    // "Active" would read as a workout under way right now, and send the user
    // looking for one that no longer exists.
    expect(statusLabel("active", 0)).toBe("Still open");
  });

  it("names the other two plainly", () => {
    expect(statusLabel("completed", 0)).toBe("Finished");
    // A status, not a judgement: the applier keeps every set, and §17 says a
    // missed workout is not a failure.
    expect(statusLabel("abandoned", 3)).toBe("Abandoned");
  });

  it("calls an abandoned session with nothing logged discarded", () => {
    // The row stays in history, but it was a start by mistake rather than a
    // workout cut short, and the label says so.
    expect(statusLabel("abandoned", 0)).toBe("Discarded");
  });
});

describe("formatSessionDate", () => {
  it("dates a workout in the zone it happened in", () => {
    /*
     * 01:30 UTC on the 28th is still the evening of the 27th in Chicago. Read in
     * the session's own zone this is Thursday; read in UTC it is Friday, and the
     * user's Thursday-evening workout would move a day.
     */
    const at = new Date("2026-08-28T01:30:00.000Z");

    expect(formatSessionDate(at, "America/Chicago")).toContain("27");
    expect(formatSessionDate(at, "UTC")).toContain("28");
  });

  it("falls back to the viewer's own zone when the column is null", () => {
    // An early-build session with no snapshotted zone still has to render.
    expect(formatSessionDate(new Date("2026-08-27T17:00:00.000Z"), null)).not.toBe("");
  });
});

describe("formatSessionTime", () => {
  it("reads the clock in the workout's zone", () => {
    // 22:00 UTC is 17:00 in Chicago; the hour must be the one on the gym clock.
    expect(
      formatSessionTime(new Date("2026-08-27T22:00:00.000Z"), "America/Chicago"),
    ).toContain("5");
  });
});

describe("formatSessionDuration", () => {
  it("is null for a workout that never ended", () => {
    // There is no duration to report, and zero would claim it took no time.
    expect(
      formatSessionDuration(new Date("2026-08-27T17:00:00.000Z"), null),
    ).toBeNull();
  });

  it("reports whole minutes under an hour", () => {
    expect(
      formatSessionDuration(
        new Date("2026-08-27T17:00:00.000Z"),
        new Date("2026-08-27T17:47:00.000Z"),
      ),
    ).toBe("47 min");
  });

  it("rounds to the nearest minute rather than showing seconds", () => {
    expect(
      formatSessionDuration(
        new Date("2026-08-27T17:00:00.000Z"),
        new Date("2026-08-27T17:47:40.000Z"),
      ),
    ).toBe("48 min");
  });

  it("splits hours out once past sixty minutes", () => {
    expect(
      formatSessionDuration(
        new Date("2026-08-27T17:00:00.000Z"),
        new Date("2026-08-27T18:35:00.000Z"),
      ),
    ).toBe("1 h 35 min");
  });

  it("drops the minutes when there are none", () => {
    expect(
      formatSessionDuration(
        new Date("2026-08-27T17:00:00.000Z"),
        new Date("2026-08-27T19:00:00.000Z"),
      ),
    ).toBe("2 h");
  });

  it("refuses to report a negative duration", () => {
    /*
     * Reachable rather than paranoid: `completedAt` is minted on the DEVICE and
     * `startedAt` may have been minted on a different one, so a phone whose clock
     * is behind can produce a finish that precedes its own start. "-3 min" is
     * worse than saying nothing.
     */
    expect(
      formatSessionDuration(
        new Date("2026-08-27T17:00:00.000Z"),
        new Date("2026-08-27T16:57:00.000Z"),
      ),
    ).toBeNull();
  });
});
