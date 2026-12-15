import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ReviewScreen } from "@/features/reviews/review-screen";
import {
  REVIEW_METRICS_SCHEMA_VERSION,
  UNREAD_REFRESH_SIGNALS,
  type AllowedActionView,
  type CycleReviewView,
  type ReviewEligibility,
  type ReviewExerciseMetrics,
} from "@/lib/reviews/contract";
import type { UnitSystem } from "@/lib/workouts/load-units";

/**
 * The review screen's four answers, and the two buttons that change something.
 *
 * The screen is the one place a person reads the engine's verdict, so what is
 * asserted here is that every figure on it comes from the payload and that a
 * refusal is stated rather than silently rendered as an inert control: a
 * disabled button with no reason beside it is indistinguishable from a bug.
 */

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/review/cycle",
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const CYCLE_ID = "01936b3c-0000-7000-8000-00000000c001";
const REVIEW_ID = "01936b3c-0000-7000-8000-00000000e001";
const BENCH_ID = "01936b3c-0000-7000-8000-0000000000b1";
const DAY_ID = "01936b3c-0000-7000-8000-0000000000d1";
/** The draft cycle the model's plan lands in. */
const AI_CYCLE_ID = "01936b3c-0000-7000-8000-00000000c003";

function exercise(
  overrides: Partial<ReviewExerciseMetrics> = {},
): ReviewExerciseMetrics {
  return {
    ...UNREAD_REFRESH_SIGNALS,
    exerciseId: BENCH_ID,
    name: "Bench press",
    modality: "weight_reps",
    sessions: 4,
    plannedSets: 12,
    completedSets: 11,
    status: "up",
    stallCount: 0,
    trend: { metric: "e1rm", first: 100, last: 105, unit: "kg" },
    avgRir: 1.5,
    painSessions: 0,
    why: ["Every set hit {0} reps — add {1} {2}.", 8, 2.5, "kg"],
    ...overrides,
  };
}

function action(overrides: Partial<AllowedActionView> = {}): AllowedActionView {
  return {
    id: "01936b3c-0000-7000-8000-00000000a001",
    action: "increase_weight",
    scope: "exercise",
    exerciseId: BENCH_ID,
    workoutDayId: null,
    current: null,
    proposed: null,
    reasonCode: "every_set_hit",
    explanation: "Every set hit its target, so the load goes up.",
    blocked: false,
    blockingReasons: [],
    ...overrides,
  };
}

function review(overrides: Partial<CycleReviewView> = {}): CycleReviewView {
  return {
    id: REVIEW_ID,
    cycleId: CYCLE_ID,
    computedAt: "2026-09-08T12:00:00.000Z",
    schemaVersion: REVIEW_METRICS_SCHEMA_VERSION,
    adherencePct: 66.67,
    setCompletionPct: 91.67,
    stale: false,
    metrics: {
      schemaVersion: REVIEW_METRICS_SCHEMA_VERSION,
      window: {
        startsOn: "2026-08-24",
        endsOn: "2026-09-06",
        timeZone: "America/Chicago",
      },
      scheduledWorkouts: 6,
      completedWorkouts: 4,
      abandonedWorkouts: 1,
      plannedSets: 12,
      completedSets: 11,
      exercises: [exercise()],
      stalls: [],
      painExercises: [],
      records: 2,
      missingData: ["effort"],
    },
    actions: [action()],
    ...overrides,
  };
}

type Payload = { eligibility: ReviewEligibility; review: CycleReviewView | null };

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Stubs the three endpoints the screen speaks to. `computed` is what a POST
 * answers with, so a test can prove the button refetches rather than merely
 * firing.
 */
function renderScreen(
  payload: Payload,
  options: {
    computed?: CycleReviewView;
    unitSystem?: UnitSystem;
    conflict?: string;
    /** Measuring is refused this many times before it works. */
    computeFailures?: number;
    /** Opened by the "Review this cycle" tap (`?measure=1`). */
    measureOnArrival?: boolean;
    aiEnabled?: boolean;
    /** The `ai-plan` route's refusal message, when it refuses. */
    aiConflict?: string;
    /** The `ai-plan` request never answers, as while the model is still planning. */
    aiPending?: boolean;
    cycleWindow?: { startsOn: string; endsOn: string };
    today?: string;
    /** The preference route's refusal message, when it refuses. */
    preferenceError?: string;
    aiResult?: Partial<{
      cycleId: string;
      existing: boolean;
      source: "ai" | "deterministic";
      summary: string;
      warnings: string[];
      fallbackReason: string | null;
    }>;
  } = {},
): { fetch: ReturnType<typeof vi.fn> } {
  let current = payload;
  let computeFailures = options.computeFailures ?? 0;

  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith("/ai-plan")) {
      if (options.aiPending === true) return new Promise<Response>(() => undefined);
      if (options.aiConflict !== undefined) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: { code: "conflict", message: options.aiConflict },
              reason: "ai_disabled",
            }),
            { status: 409, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        json({
          cycleId: AI_CYCLE_ID,
          existing: false,
          source: "ai",
          summary: "Bench goes up, the rest holds.",
          warnings: [],
          fallbackReason: null,
          ...options.aiResult,
        }),
      );
    }

    if (url.includes("/preference")) {
      if (options.preferenceError !== undefined) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: { code: "conflict", message: options.preferenceError },
            }),
            { status: 409, headers: { "content-type": "application/json" } },
          ),
        );
      }
      const patch = JSON.parse(String(init?.body ?? "{}")) as {
        favorite?: boolean;
        disliked?: boolean;
      };
      return Promise.resolve(
        json({
          preference: {
            exerciseId: BENCH_ID,
            favorite: patch.favorite ?? false,
            disliked: patch.disliked ?? false,
          },
        }),
      );
    }

    if (url.endsWith("/deterministic-plan")) {
      if (options.conflict !== undefined) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: { code: "conflict", message: options.conflict },
            }),
            { status: 409, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        json({ cycleId: "01936b3c-0000-7000-8000-00000000c002", existing: false }),
      );
    }

    if (init?.method === "POST") {
      if (computeFailures > 0) {
        computeFailures -= 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: { code: "internal", message: "down" } }),
            { status: 503, headers: { "content-type": "application/json" } },
          ),
        );
      }
      const computed = options.computed ?? current.review ?? review();
      current = {
        eligibility: {
          status: "reviewed",
          reviewId: computed.id,
          stale: computed.stale,
        },
        review: computed,
      };
      return Promise.resolve(json({ review: computed }));
    }

    return Promise.resolve(json(current));
  });

  vi.stubGlobal("fetch", fetchMock);

  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        })
      }
    >
      <ReviewScreen
        cycleId={CYCLE_ID}
        unitSystem={options.unitSystem ?? "metric"}
        aiEnabled={options.aiEnabled ?? false}
        measureOnArrival={options.measureOnArrival ?? false}
        cycleWindow={options.cycleWindow ?? null}
        today={options.today ?? null}
      />
    </QueryClientProvider>,
  );

  return { fetch: fetchMock };
}

afterEach(() => {
  router.push.mockClear();
  router.refresh.mockClear();
  router.replace.mockClear();
  vi.unstubAllGlobals();
});

describe("review screen", () => {
  it("says the review could not be loaded and reloads it on Retry", async () => {
    let failing = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          failing
            ? new Response(
                JSON.stringify({ error: { code: "internal", message: "down" } }),
                { status: 503, headers: { "content-type": "application/json" } },
              )
            : json({ eligibility: { status: "archived" }, review: null }),
        ),
      ),
    );
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ReviewScreen cycleId={CYCLE_ID} unitSystem="metric" />
      </QueryClientProvider>,
    );

    const failure = await screen.findByTestId("review-load-error");
    expect(within(failure).getByRole("alert").textContent).toContain(
      "Could not load this review",
    );

    failing = false;
    fireEvent.click(screen.getByTestId("review-load-retry"));

    expect(await screen.findByTestId("review-archived")).toBeDefined();
    expect(screen.queryByTestId("review-load-error")).toBeNull();
  });

  it("says when the window closes and offers nothing to compute", async () => {
    renderScreen({
      eligibility: { status: "open", endsOn: "2026-09-20", today: "2026-09-08" },
      review: null,
    });

    const card = await screen.findByTestId("review-window-open");
    expect(card.textContent).toContain("window closes");
    expect(screen.queryByTestId("compute-review")).toBeNull();
    expect(screen.queryByTestId("use-deterministic-plan")).toBeNull();
  });

  it("names the plan by its dates, and says when it is still running", async () => {
    renderScreen(
      {
        eligibility: { status: "open", endsOn: "2026-09-20", today: "2026-09-08" },
        review: null,
      },
      {
        cycleWindow: { startsOn: "2026-09-07", endsOn: "2026-09-20" },
        today: "2026-09-08",
      },
    );

    await screen.findByTestId("review-window-open");
    const subtitle = document.querySelector(".nx-pagehdr-sub")?.textContent;
    expect(subtitle).toContain("Sep 7");
    expect(subtitle).toContain("in progress");
    expect(subtitle).not.toContain("just ended");
  });

  it("drops in progress once the plan has ended", async () => {
    renderScreen(
      { eligibility: { status: "ended" }, review: null },
      {
        cycleWindow: { startsOn: "2026-09-07", endsOn: "2026-09-20" },
        today: "2026-09-21",
      },
    );

    await screen.findByTestId("compute-review");
    const subtitle = document.querySelector(".nx-pagehdr-sub")?.textContent;
    expect(subtitle).toContain("Sep 7");
    expect(subtitle).not.toContain("in progress");
    expect(subtitle).not.toContain("just ended");
  });

  it("refuses a reset cycle a review", async () => {
    renderScreen({ eligibility: { status: "archived" }, review: null });

    expect((await screen.findByTestId("review-archived")).textContent).toContain(
      "reset this cycle",
    );
    expect(screen.queryByTestId("compute-review")).toBeNull();
  });

  it("measures an ended cycle as the screen opens when the tap asked for it, with no second question", async () => {
    const { fetch } = renderScreen(
      { eligibility: { status: "ended" }, review: null },
      { measureOnArrival: true },
    );

    // The tap on "Review this cycle" was the decision: nothing asks again.
    expect((await screen.findByTestId("review-tile-adherence")).textContent).toBe(
      "67%",
    );
    expect(screen.getByTestId("review-tile-set-completion").textContent).toBe("92%");
    expect(screen.getByTestId("review-tile-workouts").textContent).toBe("4 of 6");
    expect(screen.getByTestId("review-tile-records").textContent).toBe("2");
    // No time budget set anything aside, so there is nothing to say about it.
    expect(screen.queryByTestId("review-tile-deferred")).toBeNull();

    expect(screen.queryByTestId("compute-review")).toBeNull();
    expect(screen.queryByTestId("review-not-computed")).toBeNull();
    // Once, even though the answer re-rendered the screen several times.
    const posts = fetch.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts).toHaveLength(1);
    // And the request leaves the address, so a reload or Back does not repeat it.
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith(`/review/${CYCLE_ID}`, {
      scroll: false,
    });
  });

  it("measures nothing on a plain visit to an ended cycle, and asks with a button", async () => {
    const { fetch } = renderScreen({ eligibility: { status: "ended" }, review: null });

    const button = await screen.findByTestId("compute-review");
    expect(button.textContent).toBe("Review the cycle");
    expect(screen.getByTestId("review-not-computed").textContent).toContain(
      "Ready to review",
    );
    expect(screen.queryByTestId("review-measuring")).toBeNull();
    // Back, a reload and a bookmark are not decisions: computing completes the cycle.
    expect(fetch.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);
    expect(router.replace).not.toHaveBeenCalled();

    fireEvent.click(button);

    expect(await screen.findByTestId("review-tile-adherence")).toBeDefined();
    expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(
      1,
    );
  });

  it("stops saying it is measuring once the answer is in, even if the cycle still reads as ended", async () => {
    let posted = false;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        if (init?.method === "POST") posted = true;
        return Promise.resolve(
          init?.method === "POST"
            ? json({ review: review() })
            : json({ eligibility: { status: "ended" }, review: null }),
        );
      }),
    );
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
          })
        }
      >
        <ReviewScreen cycleId={CYCLE_ID} unitSystem="metric" measureOnArrival />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(posted).toBe(true));
    await waitFor(() => expect(screen.queryByTestId("review-measuring")).toBeNull());
  });

  it("keeps saying it is measuring when the address loses the request mid-way", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? new Promise<Response>(() => undefined)
          : Promise.resolve(json({ eligibility: { status: "ended" }, review: null })),
      ),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const view = (measure: boolean) => (
      <QueryClientProvider client={client}>
        <ReviewScreen
          cycleId={CYCLE_ID}
          unitSystem="metric"
          measureOnArrival={measure}
        />
      </QueryClientProvider>
    );
    const { rerender } = render(view(true));
    await screen.findByTestId("review-measuring");

    // `router.replace` hands the screen the plain address: same screen, no request.
    rerender(view(false));

    expect(screen.getByTestId("review-measuring")).toBeDefined();
    expect(screen.queryByTestId("compute-review")).toBeNull();
  });

  it("says it is measuring while the answer is on its way, not a button to press", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? new Promise<Response>(() => undefined)
          : Promise.resolve(json({ eligibility: { status: "ended" }, review: null })),
      ),
    );
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
          })
        }
      >
        <ReviewScreen cycleId={CYCLE_ID} unitSystem="metric" measureOnArrival />
      </QueryClientProvider>,
    );

    expect((await screen.findByTestId("review-measuring")).textContent).toBe(
      "Measuring this cycle\u2026",
    );
    expect(screen.queryByTestId("compute-review")).toBeNull();
  });

  it("asks only when measuring did not finish, and the same button measures it", async () => {
    const { fetch } = renderScreen(
      { eligibility: { status: "ended" }, review: null },
      { computeFailures: 1, measureOnArrival: true },
    );

    const button = await screen.findByTestId("compute-review");
    expect(button.textContent).toBe("Review the cycle");
    expect(screen.getByTestId("review-not-computed").textContent).toContain(
      "Measuring did not finish",
    );
    expect(screen.queryByTestId("review-measuring")).toBeNull();
    // Not retried on its own: one request so far.
    expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(
      1,
    );

    fireEvent.click(button);

    expect(await screen.findByTestId("review-tile-adherence")).toBeDefined();
    expect(screen.queryByTestId("compute-review")).toBeNull();
    expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(
      2,
    );
  });

  it("measures nothing for a cycle that is still running or was reset", async () => {
    const { fetch } = renderScreen({
      eligibility: { status: "open", endsOn: "2026-09-20", today: "2026-09-08" },
      review: null,
    });

    await screen.findByTestId("review-window-open");
    expect(fetch.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);
  });

  it("says how many sets were skipped to fit the time, in the lifter's words", async () => {
    const view = review();
    view.metrics = { ...view.metrics, deferredSets: 3 };
    renderScreen({
      eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
      review: view,
    });

    expect((await screen.findByTestId("review-tile-deferred")).textContent).toBe(
      "3 sets skipped to fit your time",
    );
  });

  it("counts one skipped set as one set", async () => {
    const view = review();
    view.metrics = { ...view.metrics, deferredSets: 1 };
    renderScreen({
      eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
      review: view,
    });

    expect((await screen.findByTestId("review-tile-deferred")).textContent).toBe(
      "1 set skipped to fit your time",
    );
  });

  it("compares the target and what was completed in the same last workout, in the words every screen uses", async () => {
    const view = review();
    view.metrics.exercises = [
      exercise({
        targetEvaluation: "graded",
        capturedTarget: { sets: 3, reps: null, seconds: 50 },
        latestCompletion: { sets: 2, min: 45, max: 50, unit: "s" },
      }),
    ];
    renderScreen({
      eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
      review: view,
    });
    expect(
      (await screen.findByTestId(`review-target-${BENCH_ID}`)).textContent,
    ).toContain("3 × 50 s");
    expect(
      (await screen.findByTestId(`review-target-${BENCH_ID}`)).textContent,
    ).not.toContain("captured");
    expect(
      screen.getByTestId(`review-completed-target-${BENCH_ID}`).textContent,
    ).toContain("2 planned sets last workout · 45–50 s");
    expect(screen.getByTestId(`review-sets-${BENCH_ID}`).textContent).toContain("11");
  });

  it("draws each exercise from the review and nothing else", async () => {
    renderScreen({
      eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
      review: review(),
    });

    const card = await screen.findByTestId(`review-exercise-${BENCH_ID}`);
    expect(within(card).getByTestId(`review-status-${BENCH_ID}`).textContent).toBe(
      "↑ Up",
    );
    expect(within(card).getByTestId(`review-trend-${BENCH_ID}`).textContent).toContain(
      "Estimated 1RM 100 kg → 105 kg",
    );
    expect(within(card).getByTestId(`review-sets-${BENCH_ID}`).textContent).toContain(
      "11",
    );
    // How the sets felt in the lifter's words, never a number of reps. A mean of
    // 1.5 is nearer Right (2) than Hard (0).
    expect(within(card).getByTestId(`review-effort-${BENCH_ID}`).textContent).toBe(
      "Right",
    );
    expect(within(card).getByTestId(`review-stalls-${BENCH_ID}`).textContent).toBe("0");
    // The engine hands over a template and its arguments; the sentence is made here.
    expect(within(card).getByTestId(`review-why-${BENCH_ID}`).textContent).toBe(
      "Next: Every set hit 8 reps — add 2.5 kg.",
    );
    expect(screen.getByTestId("review-missing-data").textContent).toContain(
      "how hard your sets felt",
    );
  });

  it("reads a stored kilogram trend in the unit the reader works in", async () => {
    renderScreen(
      {
        eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
        review: review(),
      },
      { unitSystem: "imperial" },
    );

    expect(
      (await screen.findByTestId(`review-trend-${BENCH_ID}`)).textContent,
    ).toContain("220.45 lb → 231.5 lb");
  });

  it.each([
    [0.5, "Hard"],
    [0.99, "Hard"],
    [1, "Right"],
    [1.5, "Right"],
    [2.99, "Right"],
    [3, "Easy"],
    [4, "Easy"],
  ])("reads an average of %s reps in reserve as %s", async (avgRir, word) => {
    renderScreen({
      eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
      review: review({
        metrics: { ...review().metrics, exercises: [exercise({ avgRir })] },
      }),
    });

    const effort = await screen.findByTestId(`review-effort-${BENCH_ID}`);
    expect(effort.textContent).toBe(word);
  });

  it("calls a step down for two Hard workouts a step down, not a deload", async () => {
    renderScreen({
      eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
      review: review({
        metrics: {
          ...review().metrics,
          exercises: [
            exercise({
              status: "deload",
              avgRir: 0,
              why: ["Hard two workouts running. Down {0} {1}.", 2.5, "kg"],
            }),
          ],
        },
        actions: [
          action({
            action: "decrease_weight",
            reasonCode: "felt_hard",
            explanation: "You rated the last set Hard two workouts running.",
          }),
        ],
      }),
    });

    const card = await screen.findByTestId(`review-exercise-${BENCH_ID}`);
    expect(within(card).getByTestId(`review-status-${BENCH_ID}`).textContent).toBe(
      "↓ Down a step",
    );
    const move = await screen.findByTestId(`review-action-decrease_weight-${BENCH_ID}`);
    expect(move.textContent).toContain("Down a step");
    expect(move.textContent).not.toContain("Deload");
  });

  it("still calls a step down stored with the em-dash wording a step down", async () => {
    renderScreen({
      eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
      review: review({
        metrics: {
          ...review().metrics,
          exercises: [
            exercise({
              status: "deload",
              avgRir: 0,
              why: ["Hard two workouts running — down {0} {1}.", 2.5, "kg"],
            }),
          ],
        },
        actions: [
          action({
            action: "decrease_weight",
            reasonCode: "felt_hard",
            explanation: "You rated the last set Hard two workouts running.",
          }),
        ],
      }),
    });

    const card = await screen.findByTestId(`review-exercise-${BENCH_ID}`);
    expect(within(card).getByTestId(`review-status-${BENCH_ID}`).textContent).toBe(
      "↓ Down a step",
    );
    expect(within(card).getByTestId(`review-why-${BENCH_ID}`).textContent).toBe(
      "Next: Hard two workouts running. Down 2.5 kg.",
    );
    const move = await screen.findByTestId(`review-action-decrease_weight-${BENCH_ID}`);
    expect(move.textContent).toContain("Down a step");
    expect(move.textContent).not.toContain("Deload");
  });

  it("says a trend needs two sessions rather than drawing a line from one", async () => {
    renderScreen({
      eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
      review: review({
        metrics: {
          ...review().metrics,
          exercises: [
            exercise({
              status: "first",
              trend: { metric: null, first: null, last: null, unit: null },
              avgRir: null,
              why: null,
            }),
          ],
        },
      }),
    });

    const card = await screen.findByTestId(`review-exercise-${BENCH_ID}`);
    expect(within(card).getByTestId(`review-trend-${BENCH_ID}`).textContent).toBe(
      "Not enough workouts to show a trend.",
    );
    expect(within(card).getByTestId(`review-effort-${BENCH_ID}`).textContent).toBe(
      "Not rated",
    );
    expect(within(card).queryByTestId(`review-why-${BENCH_ID}`)).toBeNull();
  });

  it("groups the moves by what they apply to and keeps blocked ones behind one why", async () => {
    renderScreen({
      eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
      review: review({
        actions: [
          action(),
          action({
            id: "01936b3c-0000-7000-8000-00000000a002",
            action: "introduce_inspiration_exercise",
            scope: "cycle",
            exerciseId: null,
            blocked: true,
            reasonCode: "inspiration_pipeline_absent",
            explanation: "Something new could go in here.",
            blockingReasons: [
              {
                reasonCode: "inspiration_pipeline_absent",
                explanation: "The inspiration inbox is not built yet.",
              },
            ],
          }),
          action({
            id: "01936b3c-0000-7000-8000-00000000a003",
            action: "shorten_workout",
            scope: "workout_day",
            exerciseId: null,
            workoutDayId: DAY_ID,
            reasonCode: "workouts_ran_long",
            explanation: "This day ran long every time.",
          }),
        ],
      }),
    });

    await screen.findByTestId("review-actions-exercise");
    expect(screen.getByTestId("review-actions-workout_day")).toBeDefined();
    expect(screen.getByTestId("review-actions-cycle")).toBeDefined();

    // An exercise-scope row names its exercise, because nine of the thirteen
    // kinds are emitted once per exercise.
    const ready = screen.getByTestId(`review-action-increase_weight-${BENCH_ID}`);
    expect(ready.textContent).toContain("Add weight");
    expect(ready.textContent).toContain("Bench press");
    expect(ready.getAttribute("data-state")).not.toBe("blocked");

    // A move that changes something is a row of its own, outside any fold.
    expect(ready.closest("details")).toBeNull();

    // A blocked one is not a row: it waits, with its reason, behind the
    // scope's one "why" disclosure, which starts closed.
    const blocked = screen.getByTestId("review-action-introduce_inspiration_exercise");
    expect(blocked.getAttribute("data-state")).toBe("blocked");
    expect(blocked.textContent).toContain("The inspiration inbox is not built yet.");
    const why = screen.getByTestId("review-actions-cycle-blocked");
    expect(blocked.closest("details")).toBe(why);
    expect((why as HTMLDetailsElement).open).toBe(false);
    expect(why.querySelector("summary")?.textContent).toBe("Why not other changes?");
    // The fold already says these are not on offer; no row repeats it.
    expect(blocked.textContent).not.toContain("Blocked");

    expect(
      screen.getByTestId(`review-action-shorten_workout-${DAY_ID}`).textContent,
    ).toContain("Shorten the workout");
  });

  it("lists every blocked move of a scope under its one disclosure", async () => {
    renderScreen({
      eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
      review: review({
        actions: [
          action({
            id: "01936b3c-0000-7000-8000-00000000a006",
            action: "keep",
            blocked: true,
            reasonCode: "no_change_needed",
            explanation: "Nothing in this cycle calls for that change.",
            blockingReasons: [
              {
                reasonCode: "no_change_needed",
                explanation: "Nothing in this cycle calls for that change.",
              },
            ],
          }),
          action(),
          action({
            id: "01936b3c-0000-7000-8000-00000000a007",
            action: "decrease_weight",
            blocked: true,
            reasonCode: "no_change_needed",
            explanation: "Nothing in this cycle calls for that change.",
            blockingReasons: [
              {
                reasonCode: "pain_reported",
                explanation: "You reported pain here.",
              },
            ],
          }),
        ],
      }),
    });

    const box = await screen.findByTestId("review-actions-exercise");
    const folds = box.querySelectorAll("details");
    expect(folds).toHaveLength(1);
    const why = within(box).getByTestId("review-actions-exercise-blocked");
    expect(folds[0]).toBe(why);

    // Each blocked move is named, with the exercise it is about and its reason.
    const keep = within(why).getByTestId(`review-action-keep-${BENCH_ID}`);
    expect(keep.textContent).toContain("Keep the same targets");
    expect(keep.textContent).toContain("Bench press");
    expect(keep.textContent).toContain("Nothing in this cycle calls for that change.");
    const deload = within(why).getByTestId(`review-action-decrease_weight-${BENCH_ID}`);
    expect(deload.textContent).toContain("Deload");
    expect(deload.textContent).toContain("You reported pain here.");

    // The one ready move stays a row of the box, outside the fold. Nothing ranks
    // the moves, so it carries no badge claiming to be the one to pick.
    const ready = within(box).getByTestId(`review-action-increase_weight-${BENCH_ID}`);
    expect(ready.closest("details")).toBeNull();
    expect(ready.getAttribute("data-state")).toBe("ready");
    expect(ready.textContent).not.toContain("Ready");
    expect(ready.textContent).not.toContain("Recommended");
  });

  it("leaves a scope with nothing blocked without a disclosure", async () => {
    renderScreen({
      eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
      review: review(),
    });

    const box = await screen.findByTestId("review-actions-exercise");
    expect(box.querySelector("details")).toBeNull();
    expect(screen.queryByTestId("review-actions-exercise-blocked")).toBeNull();
  });

  it("offers a refresh and withholds the next cycle while the numbers are behind", async () => {
    renderScreen({
      eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: true },
      review: review({ stale: true }),
    });

    expect(await screen.findByTestId("review-stale")).toBeDefined();
    expect(screen.getByTestId("refresh-review")).toBeDefined();

    const plan = screen.getByTestId("use-deterministic-plan");
    expect((plan as HTMLButtonElement).disabled).toBe(true);
    // Disabled is not an explanation; the reason sits beside the button.
    expect(screen.getByTestId("use-deterministic-plan-blocked").textContent).toContain(
      "Refresh it before planning",
    );
  });

  it("opens the drafted plan once the deterministic draft exists", async () => {
    renderScreen({
      eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
      review: review(),
    });

    const plan = await screen.findByTestId("use-deterministic-plan");
    expect(plan.textContent).toBe("Plan next cycle");
    expect((plan as HTMLButtonElement).disabled).toBe(false);
    plan.click();

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(
        "/plan/01936b3c-0000-7000-8000-00000000c002",
      );
    });
  });

  it("offers the model nothing to do on an instance with no model", async () => {
    renderScreen({
      eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
      review: review(),
    });

    await screen.findByTestId("use-deterministic-plan");
    expect(screen.queryByTestId("use-ai-plan")).toBeNull();
  });

  it("asks the model for the next cycle and opens what it planned", async () => {
    renderScreen(
      {
        eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
        review: review(),
      },
      { aiEnabled: true },
    );

    const ask = await screen.findByTestId("use-ai-plan");
    expect(ask.textContent).toBe("Let the coach plan it");
    // The engine's plan stays on offer beside it.
    expect(screen.getByTestId("use-deterministic-plan").textContent).toBe(
      "Plan next cycle",
    );

    ask.click();

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/plan/${AI_CYCLE_ID}`);
    });
    expect(router.refresh).toHaveBeenCalled();
    // Asking again would plan a second cycle, so the two offers become one way in.
    expect((await screen.findByTestId("open-drafted-plan")).getAttribute("href")).toBe(
      `/plan/${AI_CYCLE_ID}`,
    );
    expect(screen.queryByTestId("use-ai-plan")).toBeNull();
    expect(screen.queryByTestId("use-deterministic-plan")).toBeNull();
  });

  it("shows the drafting bar while the coach is planning", async () => {
    renderScreen(
      {
        eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
        review: review(),
      },
      { aiEnabled: true, aiPending: true },
    );

    expect(screen.queryByTestId("drafting-progress")).toBeNull();
    (await screen.findByTestId("use-ai-plan")).click();

    expect(await screen.findByTestId("drafting-progress")).not.toBeNull();
  });

  it("withholds both ways to plan while the numbers are behind", async () => {
    renderScreen(
      {
        eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: true },
        review: review({ stale: true }),
      },
      { aiEnabled: true },
    );

    const ask = await screen.findByTestId("use-ai-plan");
    expect((ask as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByTestId("use-deterministic-plan") as HTMLButtonElement).disabled,
    ).toBe(true);
    // One reason for both, beside them, rather than two inert buttons.
    expect(screen.getByTestId("use-deterministic-plan-blocked").textContent).toContain(
      "Refresh it before planning",
    );
  });

  it("states the model route's refusal in its own words", async () => {
    renderScreen(
      {
        eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
        review: review(),
      },
      { aiEnabled: true, aiConflict: "This instance has no model to ask." },
    );

    (await screen.findByTestId("use-ai-plan")).click();

    expect((await screen.findByTestId("ai-plan-error")).textContent).toBe(
      "This instance has no model to ask.",
    );
    expect(screen.queryByTestId("deterministic-plan-error")).toBeNull();
    expect(router.push).not.toHaveBeenCalled();
    // A refusal leaves both ways to plan on the screen.
    expect(screen.getByTestId("use-deterministic-plan")).toBeDefined();
  });

  it("shows the server's refusal when the next cycle cannot be drafted", async () => {
    renderScreen(
      {
        eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
        review: review(),
      },
      { conflict: "You already have another cycle waiting to start." },
    );

    (await screen.findByTestId("use-deterministic-plan")).click();

    expect((await screen.findByTestId("deterministic-plan-error")).textContent).toBe(
      "You already have another cycle waiting to start.",
    );
    expect(router.push).not.toHaveBeenCalled();
  });

  it("lists what a refresh offer would put in an exercise's place", async () => {
    const secondId = "01936b3c-0000-7000-8000-0000000000b2";
    renderScreen({
      eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
      review: review({
        actions: [
          action({
            id: "01936b3c-0000-7000-8000-00000000a004",
            action: "refresh_exercise",
            reasonCode: "refresh_due_tenure",
            explanation: "Bench press has been in your plan for 3 cycles.",
            proposed: {
              candidates: [
                {
                  exerciseId: secondId,
                  name: "Incline Dumbbell Press",
                  sets: 3,
                  repMin: 8,
                  repMax: 12,
                  source: "inspiration",
                  why: "refresh_due_tenure",
                },
                {
                  exerciseId: "01936b3c-0000-7000-8000-0000000000b3",
                  name: "Machine Chest Press",
                  sets: 3,
                  repMin: 10,
                  repMax: 15,
                  source: "catalog",
                  why: "refresh_due_tenure",
                },
              ],
            },
          }),
        ],
      }),
    });

    const card = await screen.findByTestId(
      `review-action-refresh_exercise-${BENCH_ID}`,
    );
    expect(card.textContent).toContain("Refresh this exercise");
    expect(card.textContent).toContain("3 cycles");

    const list = within(card).getByTestId(
      `review-action-refresh_exercise-${BENCH_ID}-candidates`,
    );
    const first = within(list).getByTestId(`refresh-candidate-${secondId}`);
    expect(first.textContent).toContain("Incline Dumbbell Press");
    expect(first.textContent).toContain("3 × 8–12");
    // Where a suggestion came from, because the two are not the same promise:
    // one the user asked for, one the app found.
    expect(first.textContent).toContain("From your inbox");
    expect(
      within(list).getByTestId("refresh-candidate-01936b3c-0000-7000-8000-0000000000b3")
        .textContent,
    ).toContain("From the library");
  });

  it("offers nothing to choose from when the refresh is blocked", async () => {
    renderScreen({
      eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
      review: review({
        actions: [
          action({
            id: "01936b3c-0000-7000-8000-00000000a005",
            action: "refresh_exercise",
            reasonCode: "pain_reported",
            explanation: "You reported pain here, so nothing is being swapped.",
            blocked: true,
            blockingReasons: [
              {
                reasonCode: "pain_reported",
                explanation: "You reported pain here, so nothing is being swapped.",
              },
            ],
            proposed: null,
          }),
        ],
      }),
    });

    const card = await screen.findByTestId(
      `review-action-refresh_exercise-${BENCH_ID}`,
    );
    expect(card.getAttribute("data-state")).toBe("blocked");
    expect(card.textContent).toContain("nothing is being swapped");
    expect(
      within(card).queryByTestId(
        `review-action-refresh_exercise-${BENCH_ID}-candidates`,
      ),
    ).toBeNull();
  });

  it("records that an exercise is not for the reader, and says so afterwards", async () => {
    const { fetch } = renderScreen({
      eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
      review: review(),
    });

    const button = await screen.findByTestId(`review-dislike-${BENCH_ID}`);
    expect(button.getAttribute("aria-pressed")).toBe("false");

    button.click();

    await waitFor(() => {
      expect(
        screen.getByTestId(`review-dislike-${BENCH_ID}`).getAttribute("aria-pressed"),
      ).toBe("true");
    });

    const call = fetch.mock.calls.find(([url]) => String(url).includes("/preference"));
    expect(call?.[0]).toBe(`/api/exercises/${BENCH_ID}/preference`);
    expect(call?.[1]?.method).toBe("PUT");
    // Only the flag the button owns, so releasing it later cannot overwrite a
    // favourite this screen never showed.
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ disliked: true });
  });

  it("says a dislike did not save rather than showing it as saved", async () => {
    renderScreen(
      {
        eligibility: { status: "reviewed", reviewId: REVIEW_ID, stale: false },
        review: review(),
      },
      { preferenceError: "That exercise is no longer in your library." },
    );

    (await screen.findByTestId(`review-dislike-${BENCH_ID}`)).click();

    expect(
      (await screen.findByTestId(`review-dislike-error-${BENCH_ID}`)).textContent,
    ).toContain("That exercise is no longer in your library.");
    expect(
      screen.getByTestId(`review-dislike-${BENCH_ID}`).getAttribute("aria-pressed"),
    ).toBe("false");
  });
});
