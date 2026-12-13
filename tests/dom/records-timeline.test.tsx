import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { RecordEntry } from "@/domain/stats/records";
import { RecordsTimeline } from "@/features/stats/records-timeline";

/**
 * The records list — what each line says, and what it says when there is
 * nothing to list.
 *
 * The counting has its own suite. What is pinned here is the reading: that a
 * category is named in words, that a load is put into the reader's unit before
 * anybody sees it, and that a rep count, a hold and a pace are not loads and
 * are left in the units they were measured in.
 */

const record = (over: Partial<RecordEntry> = {}): RecordEntry => ({
  id: "11111111-1111-4111-8111-111111111111",
  category: "highest_load",
  value: 100,
  secondaryValue: null,
  unit: "kg",
  achievedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
  exerciseId: "22222222-2222-4222-8222-222222222222",
  exerciseName: "Barbell Back Squat",
  setSummary: { loadKg: 100, reps: 5, durationSeconds: null, distanceM: null },
  ...over,
});

const line = (entry: RecordEntry): string =>
  screen.getByTestId(`record-${entry.id}`).textContent ?? "";

describe("<RecordsTimeline />", () => {
  it("names the lift, the category, the value and how long ago", () => {
    const entry = record();

    render(<RecordsTimeline records={[entry]} unit="kg" />);

    expect(line(entry)).toContain("Barbell Back Squat");
    expect(line(entry)).toContain("Heaviest set");
    expect(line(entry)).toContain("3 days ago");
    expect(screen.getByTestId(`record-value-${entry.id}`).textContent).toBe("100 kg");
  });

  it("lists each exercise once, with its records inside it", () => {
    const squat = "22222222-2222-4222-8222-222222222222";
    const bench = "33333333-3333-4333-8333-333333333333";
    const entries = [
      record({ id: "squat-load" }),
      record({ id: "squat-e1rm", category: "highest_e1rm", value: 117 }),
      record({
        id: "bench-load",
        exerciseId: bench,
        exerciseName: "Bench Press",
        value: 80,
      }),
      record({
        id: "squat-reps",
        category: "most_reps_at_load",
        unit: "reps",
        value: 5,
      }),
    ];

    render(<RecordsTimeline records={entries} unit="kg" />);

    const timeline = screen.getByTestId("records-timeline");
    const headings = [...timeline.querySelectorAll("h3")].map((h) => h.textContent);
    expect(headings).toEqual(["Barbell Back Squat", "Bench Press"]);

    const squatGroup = screen.getByTestId(`record-group-${squat}`);
    expect(
      [...squatGroup.querySelectorAll("[data-testid^='record-value-']")].map((el) =>
        el.getAttribute("data-testid"),
      ),
    ).toEqual([
      "record-value-squat-load",
      "record-value-squat-e1rm",
      "record-value-squat-reps",
    ]);
    expect(screen.getByTestId(`record-group-${bench}`).textContent).toContain("80 kg");
    // The lift is named once on screen, not once per record.
    const seen = timeline.cloneNode(true) as HTMLElement;
    for (const hidden of seen.querySelectorAll(".sr-only")) hidden.remove();
    expect(seen.textContent.split("Barbell Back Squat")).toHaveLength(2);
  });

  it("puts a load into the reader's own unit", () => {
    // 100 kg is 220.5 lb. The endpoint stores kilograms because the column
    // does; nothing may reach the screen still wearing them.
    const entry = record();

    render(<RecordsTimeline records={[entry]} unit="lb" />);

    expect(screen.getByTestId(`record-value-${entry.id}`).textContent).toBe("220.5 lb");
  });

  it("says which load a rep record was set at", () => {
    const entry = record({
      category: "most_reps_at_load",
      value: 12,
      secondaryValue: 80,
      unit: "reps",
      setSummary: { loadKg: 80, reps: 12, durationSeconds: null, distanceM: null },
    });

    render(<RecordsTimeline records={[entry]} unit="kg" />);

    // More reps at a lighter weight is not the same record, so the load is part
    // of the reading rather than a detail behind it.
    expect(screen.getByTestId(`record-value-${entry.id}`).textContent).toBe(
      "12 × 80 kg",
    );
  });

  it("leaves a hold in seconds and reads past a minute as a clock", () => {
    const short = record({
      id: "short",
      category: "longest_duration",
      value: 45,
      unit: "s",
      setSummary: { loadKg: null, reps: null, durationSeconds: 45, distanceM: null },
    });
    const long = record({
      id: "long",
      category: "longest_duration",
      value: 95,
      unit: "s",
      setSummary: { loadKg: null, reps: null, durationSeconds: 95, distanceM: null },
    });

    render(<RecordsTimeline records={[short, long]} unit="lb" />);

    // A hold is not a load: converting it to pounds would be nonsense, and 95
    // seconds reads as 1:35 rather than as ninety-five of something.
    expect(screen.getByTestId("record-value-short").textContent).toBe("45 s");
    expect(screen.getByTestId("record-value-long").textContent).toBe("1:35");
  });

  it("renders least assistance as a minus load times reps, in the reader's unit", () => {
    // 36.29 kg of help is 80 lb. Less help is the lift getting heavier, so the
    // sign is a minus; the set's own (negative) load is not repeated beside it.
    const entry = record({
      id: "assist",
      category: "least_assistance",
      value: 36.29,
      secondaryValue: 10,
      unit: "kg-assist",
      exerciseName: "Superband Assisted Bar Chin Up",
      setSummary: { loadKg: -36.29, reps: 10, durationSeconds: null, distanceM: null },
    });

    const { unmount } = render(<RecordsTimeline records={[entry]} unit="lb" />);

    expect(screen.getByTestId("record-value-assist").textContent).toBe(
      "\u221280 lb × 10",
    );
    expect(line(entry)).toContain("Least assistance");
    expect(line(entry)).not.toContain("-80");
    unmount();

    render(<RecordsTimeline records={[entry]} unit="kg" />);
    expect(screen.getByTestId("record-value-assist").textContent).toBe(
      "\u221236.3 kg × 10",
    );
  });

  it("reads a distance in kilometres once it passes one, and a pace per km", () => {
    const distance = record({
      id: "far",
      category: "longest_distance",
      value: 5200,
      unit: "m",
      setSummary: { loadKg: null, reps: null, durationSeconds: 1500, distanceM: 5200 },
    });
    const pace = record({
      id: "fast",
      category: "fastest_pace",
      value: 288,
      unit: "s/km",
      setSummary: { loadKg: null, reps: null, durationSeconds: 1500, distanceM: 5200 },
    });

    render(<RecordsTimeline records={[distance, pace]} unit="kg" />);

    expect(screen.getByTestId("record-value-far").textContent).toBe("5.2 km");
    // Lower is faster, so a bare 288 would read as a loss.
    expect(screen.getByTestId("record-value-fast").textContent).toBe("4:48 / km");
  });

  it("dates today's record as today and last season's by its date", () => {
    const today = record({ id: "today", achievedAt: new Date().toISOString() });
    const old = record({ id: "old", achievedAt: "2025-02-11T17:00:00.000Z" });

    render(<RecordsTimeline records={[today, old]} unit="kg" />);

    expect(screen.getByTestId("record-today").textContent).toContain("Today");
    // Past a season the date is the more useful of the two — "eight months ago"
    // stops being a measurement anybody acts on.
    expect(screen.getByTestId("record-old").textContent).toContain("2025");
  });

  it("says there are none rather than drawing an empty list", () => {
    render(<RecordsTimeline records={[]} unit="kg" />);

    expect(screen.getByTestId("records-empty").textContent).toContain("No records yet");
    expect(screen.queryByTestId("records-timeline")).toBeNull();
  });
});
