import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RecordEntry } from "@/domain/stats/records";
import { ExercisesSegment } from "@/features/stats/exercises-segment";
import type { RecordsResponse } from "@/features/stats/records-query";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import type { SeriesPoint } from "@/lib/stats/e1rm-series";
import type { EntryUnit } from "@/lib/workouts/load-units";
import type { LoggedExercise } from "@/server/stats/repository";

/**
 * Exercises — the wiring between the picker and the curve.
 *
 * The estimator and the record-marking have their own suite on the server
 * side, and the chart's geometry has its own. What is pinned here is the seam:
 * that the picker offers only lifts with a history behind them, that changing
 * it asks for THAT lift's curve, and that the kilograms coming off the wire are
 * put into the reader's own unit before anybody reads a number off the caption.
 */

const logged = (over: Partial<LoggedExercise> = {}): LoggedExercise => ({
  id: "11111111-1111-4111-8111-111111111111",
  name: "Barbell Back Squat",
  slug: "barbell-back-squat",
  modality: "weight_reps",
  sessions: 4,
  lastPerformedAt: "2026-09-01T17:00:00.000Z",
  ...over,
});

const point = (over: Partial<SeriesPoint> = {}): SeriesPoint => ({
  sessionId: "22222222-2222-4222-8222-222222222222",
  performedAt: "2026-09-01T17:00:00.000Z",
  value: 100,
  weightKg: 90,
  reps: 5,
  record: true,
  ...over,
});

const OTHER = "33333333-3333-4333-8333-333333333333";

/** Answers each stats endpoint from a table, and records what was asked. */
function stubEndpoints(bodies: Record<string, unknown>) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string) => {
      asked.push(input);
      const body = bodies[input];
      if (body === undefined) return Promise.reject(new Error(`no stub for ${input}`));
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(body),
      });
    }),
  );
  return asked;
}

function renderExercises(unit: EntryUnit = "kg") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={client}>
      <ExercisesSegment unit={unit} />
      <Sheets />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  resetUi();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("<ExercisesSegment />", () => {
  it("opens on the most recently trained lift without being asked", async () => {
    const asked = stubEndpoints({
      "/api/stats/exercises": {
        exercises: [logged(), logged({ id: OTHER, name: "Bench Press" })],
      },
      [`/api/stats/exercise/${logged().id}/e1rm`]: {
        exerciseId: logged().id,
        metric: "e1rm",
        points: [point()],
        best: point(),
      },
    });

    renderExercises();

    // The server returns them most-recent-first, and the reader came here to
    // look at something rather than to be shown an empty chart.
    expect(await screen.findByTestId("stats-exercise")).toBeDefined();
    expect(screen.getByTestId("stats-exercise").textContent).toContain(
      "Barbell Back Squat",
    );
    expect(asked).toContain(`/api/stats/exercise/${logged().id}/e1rm`);
  });

  it("charts the curve and names the best point in the reader's unit", async () => {
    stubEndpoints({
      "/api/stats/exercises": { exercises: [logged()] },
      [`/api/stats/exercise/${logged().id}/e1rm`]: {
        exerciseId: logged().id,
        metric: "e1rm",
        points: [point({ value: 90, record: false }), point({ value: 100 })],
        best: point({ value: 100 }),
      },
    });

    renderExercises("lb");

    // 100 kg is 220.5 lb. The estimate is linear in the load, so the endpoint
    // has no business holding a display preference — but nothing may reach the
    // caption still wearing kilograms.
    expect((await screen.findByTestId("series-best")).textContent).toBe("220.5 lb");
    expect(screen.getByTestId("e1rm-chart")).toBeDefined();
    expect(screen.getByTestId("series-caption").textContent).toContain(
      "Estimated 1RM per workout",
    );
  });

  it("asks for the curve of the lift that was picked", async () => {
    const asked = stubEndpoints({
      "/api/stats/exercises": {
        exercises: [
          logged(),
          logged({ id: OTHER, name: "Bench Press", slug: "bench-press" }),
        ],
      },
      [`/api/stats/exercise/${logged().id}/e1rm`]: {
        exerciseId: logged().id,
        metric: "e1rm",
        points: [point()],
        best: point(),
      },
      [`/api/stats/exercise/${OTHER}/e1rm`]: {
        exerciseId: OTHER,
        metric: "reps",
        points: [point({ value: 12 })],
        best: point({ value: 12 }),
      },
    });

    renderExercises();

    await userEvent.click(await screen.findByTestId("stats-exercise"));
    await userEvent.click(screen.getByTestId(`pick-stats-exercise-${OTHER}`));

    expect(asked).toContain(`/api/stats/exercise/${OTHER}/e1rm`);
    // The metric comes back with the data rather than being read off a flag
    // here, so a rep-counted lift retitles its own caption.
    expect((await screen.findByTestId("series-caption")).textContent).toContain(
      "Best set per workout",
    );
  });

  it("marks the records the stored estimates name, not the plotted maximum", async () => {
    stubEndpoints({
      "/api/stats/exercises": { exercises: [logged()] },
      [`/api/stats/exercise/${logged().id}/e1rm`]: {
        exerciseId: logged().id,
        metric: "e1rm",
        points: [
          // The oldest plotted session, flagged by the series because nothing
          // EARLIER IN THE SERIES beat it — but the curve is capped, and the
          // stored history knows this lift was already stronger before it.
          point({ performedAt: "2026-08-01T17:00:00.000Z", value: 100, record: true }),
          point({ performedAt: "2026-09-01T17:00:00.000Z", value: 130 }),
        ],
        records: [
          { achievedAt: "2026-01-05T17:00:00.000Z", e1rm: 125, weightKg: 110, reps: 3 },
          { achievedAt: "2026-08-01T17:00:00.000Z", e1rm: 100, weightKg: 90, reps: 5 },
          { achievedAt: "2026-09-01T17:00:00.000Z", e1rm: 130, weightKg: 115, reps: 3 },
        ],
        best: point({ value: 130 }),
      },
    });

    renderExercises();

    await screen.findByTestId("e1rm-chart");
    // One ring, on the September session: a running maximum over the plotted
    // points would have ringed August as well and claimed a record that the
    // lifter had already beaten in January.
    expect(screen.getAllByTestId("chart-record")).toHaveLength(1);
  });

  it("keeps the series' own marks for a metric records are not kept for", async () => {
    stubEndpoints({
      "/api/stats/exercises": { exercises: [logged()] },
      [`/api/stats/exercise/${logged().id}/e1rm`]: {
        exerciseId: logged().id,
        metric: "reps",
        points: [
          point({ value: 10, record: true }),
          point({ value: 12, record: true }),
        ],
        // `estimated_1rms` holds nothing for an exercise that is only ever
        // counted in reps, so the curve's own comparison is all there is.
        records: [],
        best: point({ value: 12 }),
      },
    });

    renderExercises();

    await screen.findByTestId("e1rm-chart");
    expect(screen.getAllByTestId("chart-record")).toHaveLength(2);
  });

  it("shows each lift's best from the per-lift bests, not the capped timeline", async () => {
    const best = (over: Partial<RecordEntry>): RecordEntry => ({
      id: "44444444-4444-4444-8444-444444444444",
      category: "highest_e1rm",
      value: 120,
      secondaryValue: null,
      unit: "kg",
      achievedAt: "2025-01-05T17:00:00.000Z",
      exerciseId: logged().id,
      exerciseName: "Barbell Back Squat",
      setSummary: { loadKg: 100, reps: 5, durationSeconds: null, distanceM: null },
      ...over,
    });
    const records: RecordsResponse = {
      limit: 50,
      weeks: 26,
      since: "2026-03-02",
      inWindow: 1,
      // The squat's best estimate is older than the newest fifty records, so
      // the timeline holds only a lesser category for it.
      bests: [best({})],
      records: [
        best({
          id: "55555555-5555-4555-8555-555555555555",
          category: "highest_load",
          value: 110,
          achievedAt: "2026-09-01T17:00:00.000Z",
        }),
      ],
    };
    const asked = stubEndpoints({
      "/api/stats/exercises": {
        exercises: [logged(), logged({ id: OTHER, name: "Bench Press" })],
      },
      "/api/stats/records?limit=50&weeks=26": records,
      [`/api/stats/exercise/${logged().id}/e1rm`]: {
        exerciseId: logged().id,
        metric: "e1rm",
        points: [point()],
        best: point(),
      },
    });

    renderExercises();

    const squat = await screen.findByTestId(`pick-stats-exercise-${logged().id}`);
    await waitFor(() => {
      expect(squat.textContent).toContain("120 kg");
    });
    // A lift with no standing record says so rather than borrowing another's.
    expect(
      screen.getByTestId(`pick-stats-exercise-${OTHER}`).textContent?.endsWith("—"),
    ).toBe(true);
    // The Overview's own request, so one answer serves both tabs.
    expect(asked).toContain("/api/stats/records?limit=50&weeks=26");
  });

  it("says when the list holds only the most recently trained lifts", async () => {
    stubEndpoints({
      "/api/stats/exercises": { exercises: [logged()], truncated: true },
      [`/api/stats/exercise/${logged().id}/e1rm`]: {
        exerciseId: logged().id,
        metric: "e1rm",
        points: [point()],
        best: point(),
      },
    });

    renderExercises();

    const note = await screen.findByTestId("exercises-truncated");
    expect(note.textContent).toContain("most recently trained lifts");
  });

  it("shows no note when every lift is listed", async () => {
    stubEndpoints({
      "/api/stats/exercises": { exercises: [logged()], truncated: false },
      [`/api/stats/exercise/${logged().id}/e1rm`]: {
        exerciseId: logged().id,
        metric: "e1rm",
        points: [point()],
        best: point(),
      },
    });

    renderExercises();

    await screen.findByTestId("stats-exercise");
    expect(screen.queryByTestId("exercises-truncated")).toBeNull();
  });

  it("sends nobody to a picker of three thousand lifts they have never done", async () => {
    stubEndpoints({ "/api/stats/exercises": { exercises: [] } });

    renderExercises();

    expect(await screen.findByTestId("exercises-empty")).toBeDefined();
    expect(screen.queryByTestId("stats-exercise")).toBeNull();
  });

  it("reports a curve that could not be fetched without losing the picker", async () => {
    stubEndpoints({
      "/api/stats/exercises": { exercises: [logged()] },
    });

    renderExercises();

    // The list arrived and the lift is still selectable; only this one reading
    // failed, so the card stays and says which part is missing.
    expect(await screen.findByTestId("series-error")).toBeDefined();
    expect(screen.getByTestId("stats-exercise")).toBeDefined();
  });

  it("reports a list that could not be fetched at all", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("offline"))),
    );

    renderExercises();

    expect(await screen.findByTestId("exercises-error")).toBeDefined();
  });
});
