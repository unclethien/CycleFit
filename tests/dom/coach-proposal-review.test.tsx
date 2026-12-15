import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CoachProposalReview } from "@/features/coach/coach-proposal-review";
import type { PollPace } from "@/lib/cycles/await-written-cycle";
import { formatMoveDate } from "@/features/cycles/move-date";
import { getUiState, resetUi } from "@/features/ui/sheet-store";
import { dayDate } from "@/lib/cycles/describe";
import type { CoachProposal, KnownCoachProposal } from "@/lib/coach/coach-client";
import {
  createOfflineDb,
  offlineDatabaseName,
  readSnapshot,
  writeSnapshot,
  type OfflineDb,
} from "@/lib/offline/db";
import { refreshSnapshot } from "@/lib/offline/snapshot-refresh";
import { reschedulePreviewSchema } from "@/lib/cycles/plan-change-client";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";

/**
 * Reviewing a coach proposal. What is worth pinning: the diff shows the values
 * about to be written and where each came from, approval names exactly the
 * request the server recorded, rejecting cancels it and says the plan is
 * unchanged, a rest-day exception has to be acknowledged in so many words, a
 * device with anything queued cannot approve at all, and a proposal with no
 * preview offers no approval — only a way to look at the plan.
 *
 * An approved swap also has to reach this device's offline copy. The panel
 * floats over every screen, so the approval can land where no snapshot query is
 * mounted and an invalidation would reach nothing.
 */

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

type QueueState = {
  initialized: boolean;
  status: string;
  pendingCount: number;
  reauthRequired: boolean;
  reachable: boolean;
};
const OWNER = "01936b3c-0000-7000-8000-0000000000f1";

const sync = vi.hoisted(() => ({
  db: null as unknown,
  queueOwnerId: "01936b3c-0000-7000-8000-0000000000f1" as string | null,
  state: {
    initialized: true,
    status: "saved",
    pendingCount: 0,
    reauthRequired: false,
    reachable: true,
  } as QueueState,
  engine: {
    subscribe: vi.fn(() => () => {}),
    refreshState: vi.fn(async () => sync.state),
    triggerDrain: vi.fn(async () => {}),
    getState: () => sync.state,
  },
}));
vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => sync,
}));

const CYCLE = "01936b3c-0000-7000-8000-0000000000c1";
const REQUEST = "01936b3c-0000-7000-8000-0000000000r1";
const PROPOSAL = "01936b3c-0000-7000-8000-0000000000p1";
const PLANNED = "01936b3c-0000-7000-8000-0000000000e1";
const EXERCISE = "01936b3c-0000-7000-8000-0000000000x1";
const REPLACEMENT = "01936b3c-0000-7000-8000-0000000000x2";
const NEW_CYCLE = "01936b3c-0000-7000-8000-0000000000c2";
const DAY = "01936b3c-0000-7000-8000-0000000000d1";
const HASH = "a".repeat(64);

const base = {
  proposalId: PROPOSAL,
  requestId: REQUEST,
  cycleId: CYCLE,
  expectedRevision: 3,
  contextHash: HASH,
};

const bundle = (targetLoad: number | null, exerciseId = EXERCISE) => ({
  exerciseId,
  sets: 3,
  repMin: 8,
  repMax: 8,
  targetLoad,
  targetDurationSeconds: null,
});

function editProposal(overrides: Partial<KnownCoachProposal> = {}): KnownCoachProposal {
  return {
    ...base,
    kind: "edit",
    reason: "Your last three sets were all at the top of the range.",
    preview: {
      kind: "edit",
      cycleId: CYCLE,
      expectedRevision: 3,
      contextHash: HASH,
      unit: "kg",
      changes: [
        {
          plannedExerciseId: PLANNED,
          dayOffset: 2,
          exerciseName: "Back Squat",
          mode: "permission",
          before: bundle(60),
          after: bundle(62.5),
          why: [
            "Missed reps at {0} %. Same {1} {2} again ({3} of {4} to go).",
            85,
            60,
            "kg",
            1,
            2,
          ],
        },
      ],
      warnings: ["Back Squat: pain was flagged last time."],
    },
    ...overrides,
  } as KnownCoachProposal;
}

function skipProposal(unavailableDates: string[] = []): KnownCoachProposal {
  return {
    ...base,
    kind: "skip",
    reason: "You said you are sore.",
    preview: {
      kind: "skip",
      cycleId: CYCLE,
      expectedRevision: 3,
      contextHash: HASH,
      today: "2026-09-07",
      previewOnly: true,
      restDayId: DAY,
      moves: [
        {
          workoutDayId: DAY,
          name: "Upper",
          isRest: false,
          fromDate: "2026-09-07",
          toDate: "2026-09-08",
        },
      ],
      unavailableDates,
      consecutiveWorkouts: [],
      requiresAvailabilityConfirmation: unavailableDates.length > 0,
    },
  } as KnownCoachProposal;
}

/** A reset on a trained plan that starts on a later day, as the preview states it. */
function trainedResetProposal(
  overrides: { startsOn: string; loggedWorkouts: number; startWith?: string } = {
    startsOn: "2026-09-08",
    loggedWorkouts: 3,
  },
): KnownCoachProposal {
  const proposal = resetProposal();
  if (proposal.preview?.kind !== "reset") throw new Error("expected a reset preview");
  return { ...proposal, preview: { ...proposal.preview, ...overrides } };
}

function resetProposal(): KnownCoachProposal {
  return {
    ...base,
    kind: "reset",
    reason: "This plan does not match the days you have.",
    preview: {
      kind: "reset",
      cycleId: CYCLE,
      expectedRevision: 3,
      contextHash: HASH,
      today: "2026-09-07",
      previewOnly: true,
      currentStartsOn: "2026-09-01",
      currentEndsOn: "2026-09-14",
      startsOn: "2026-09-07",
      loggedWorkouts: 0,
      keepsCurrentPlan: true,
      requiresReplacementApproval: true,
    },
  } as KnownCoachProposal;
}

type Call = { path: string; method: string; body: Record<string, unknown> };
let calls: Call[] = [];
let applied: unknown;
let opened: OfflineDb[] = [];

/** A swap the coach proposed, as the send response carries it. */
function swapProposal(): KnownCoachProposal {
  return {
    ...base,
    kind: "swap",
    reason: "You missed Monday and Thursday is clear.",
    preview: {
      kind: "swap",
      cycleId: CYCLE,
      expectedRevision: 3,
      contextHash: HASH,
      today: "2026-09-07",
      previewOnly: true,
      dates: ["2026-09-08", "2026-09-11"],
      moves: [
        {
          workoutDayId: DAY,
          name: "Upper",
          isRest: false,
          fromOffset: 1,
          toOffset: 4,
          fromDate: "2026-09-08",
          toDate: "2026-09-11",
          landsInPast: false,
        },
        {
          workoutDayId: "01936b3c-0000-7000-8000-0000000000d2",
          name: "Lower",
          isRest: false,
          fromOffset: 4,
          toOffset: 1,
          fromDate: "2026-09-11",
          toDate: "2026-09-08",
          landsInPast: false,
        },
      ],
      unavailableDates: [],
      requiresAvailabilityConfirmation: false,
    },
  } as KnownCoachProposal;
}

/** The applied swap the server answers an approval with. */
const appliedSwap = {
  kind: "swap",
  cycleId: CYCLE,
  appliedAt: "2026-09-07T15:00:00.000Z",
  revision: 4,
  today: "2026-09-07",
  dates: ["2026-09-08", "2026-09-11"],
  moves: [
    {
      workoutDayId: DAY,
      fromDate: "2026-09-08",
      toDate: "2026-09-11",
      landsInPast: false,
    },
    {
      workoutDayId: "01936b3c-0000-7000-8000-0000000000d2",
      fromDate: "2026-09-11",
      toDate: "2026-09-08",
      landsInPast: false,
    },
  ],
  unavailableDates: [],
};

/** Pull onto today, today's Push to the next day: a reschedule is not limited to a pair. */
function rescheduleProposal(unavailableDates: string[] = []): KnownCoachProposal {
  return {
    ...base,
    kind: "reschedule",
    reason: "You wanted to start with Pull.",
    preview: {
      kind: "reschedule",
      cycleId: CYCLE,
      expectedRevision: 3,
      contextHash: HASH,
      today: "2026-09-07",
      previewOnly: true,
      moves: [
        {
          workoutDayId: DAY,
          name: "Pull",
          isRest: false,
          fromOffset: 1,
          toOffset: 0,
          fromDate: "2026-09-08",
          toDate: "2026-09-07",
          landsInPast: false,
        },
        {
          workoutDayId: "01936b3c-0000-7000-8000-0000000000d2",
          name: "Push",
          isRest: false,
          fromOffset: 0,
          toOffset: 1,
          fromDate: "2026-09-07",
          toDate: "2026-09-08",
          landsInPast: false,
        },
      ],
      unavailableDates,
      requiresAvailabilityConfirmation: unavailableDates.length > 0,
    },
  } as KnownCoachProposal;
}

/** The applied reschedule the server answers an approval with. */
const appliedReschedule = {
  kind: "reschedule",
  cycleId: CYCLE,
  appliedAt: "2026-09-07T15:00:00.000Z",
  revision: 4,
  today: "2026-09-07",
  moves: [
    {
      workoutDayId: DAY,
      fromDate: "2026-09-08",
      toDate: "2026-09-07",
      landsInPast: false,
    },
    {
      workoutDayId: "01936b3c-0000-7000-8000-0000000000d2",
      fromDate: "2026-09-07",
      toDate: "2026-09-08",
      landsInPast: false,
    },
  ],
  unavailableDates: [],
};

/** A snapshot whose plan name says which copy of the plan it is. */
function snapshotNamed(name: string) {
  return workoutSnapshotSchema.parse({
    activeSession: null,
    todayPlan: {
      cycleId: CYCLE,
      planRevision: 4,
      cycleStartsOn: "2026-09-07",
      date: "2026-09-08",
      dayOffset: 1,
      workoutDayId: DAY,
      name,
      isRest: false,
      estimatedMinutes: 45,
      notes: null,
      groups: [],
      plannedExercises: [],
    },
    exerciseNames: [],
    preferences: {
      unitSystem: "metric",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
      timezone: "UTC",
    },
  });
}

/** This device's queue, named after the owner exactly as the app names it. */
function ownerDb(owner = OWNER): OfflineDb {
  const db = createOfflineDb(offlineDatabaseName(owner));
  opened.push(db);
  return db;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * A download this test releases by hand, so a competitor can overtake it.
 *
 * The first call is held open; everything after it answers at once, which is
 * what lets the same stub serve the retry that follows.
 */
function heldSnapshot(name: string) {
  let release: () => void = () => {};
  let began: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });
  let calls = 0;

  return {
    started,
    respond: (): Response | Promise<Response> => {
      calls += 1;
      if (calls > 1) return json(snapshotNamed(name));
      began();
      return new Promise<Response>((resolve) => {
        release = () => resolve(json(snapshotNamed(name)));
      });
    },
    release: () => release(),
  };
}

/**
 * A second refresh for the same account, reserving the next turn.
 *
 * Resolves once the competitor holds the fence — its reservation is taken
 * before its request goes out, so a started fetch means the turn is already
 * its. `outcome` decides whether it then fails or simply never answers.
 */
async function overtakingRefresh(
  db: OfflineDb,
  outcome: "pending" | "failed",
): Promise<void> {
  let began: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });

  void refreshSnapshot({
    db,
    owner: OWNER,
    fetchSnapshot: () =>
      new Promise<unknown>((_resolve, reject) => {
        began();
        if (outcome === "failed") reject(new TypeError("Failed to fetch"));
      }),
  }).catch(() => undefined);

  await started;
  // Let the failure path record itself before the held response is released.
  await Promise.resolve();
}

function stubNetwork(
  overrides: Record<string, () => Response | Promise<Response>> = {},
) {
  const responses: Record<string, () => Response | Promise<Response>> = {
    snapshot: () => json(snapshotNamed("Plan after the swap")),
    "/apply": () => json({ replayed: false, result: applied }),
    "/cancel": () => json({ ok: true, status: "cancelled", discardedCycleId: null }),
    "/replacement": () =>
      json({
        replacement: {
          ok: true,
          cycleId: NEW_CYCLE,
          existing: false,
          source: "deterministic",
          summary: "Four days a week, same equipment.",
          warnings: [],
        },
      }),
    ...overrides,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const path = url.startsWith("/api/workouts/snapshot")
        ? "snapshot"
        : url.replace(`/api/cycles/${CYCLE}/changes`, "").replace(/\?.*$/, "");
      calls.push({
        path,
        method: init?.method ?? "GET",
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {},
      });
      return Promise.resolve(responses[path]!());
    }),
  );
}

function renderReviewWithUnmount(proposal: CoachProposal, pace?: PollPace) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <CoachProposalReview
        proposal={proposal}
        coachName="Kai"
        {...(pace ? { pace } : {})}
      />
    </QueryClientProvider>,
  );
  return { unmount, user: userEvent.setup() };
}

function renderReview(proposal: CoachProposal, pace?: PollPace) {
  return renderReviewWithUnmount(proposal, pace).user;
}

afterEach(async () => {
  for (const db of opened) {
    db.close();
    await db.delete();
  }
  opened = [];
});

beforeEach(() => {
  calls = [];
  router.refresh.mockClear();
  router.push.mockClear();
  sync.db = null;
  sync.queueOwnerId = OWNER;
  sync.state = {
    initialized: true,
    status: "saved",
    pendingCount: 0,
    reauthRequired: false,
    reachable: true,
  };
  applied = {
    kind: "edit",
    cycleId: CYCLE,
    appliedAt: "2026-09-07T15:00:00.000Z",
    revision: 4,
    changes: [],
    consumed: [],
  };
  stubNetwork();
});

describe("CoachProposalReview", () => {
  it("shows the values about to be written, where they came from and why", () => {
    renderReview(editProposal());

    expect(screen.getByTestId("coach-proposal-reason").textContent).toContain(
      "top of the range",
    );
    const diff = screen.getByTestId("coach-proposal-diff");
    expect(diff.textContent).toContain("Back Squat");
    expect(diff.textContent).toContain("Day 3");
    expect(screen.getByTestId("plan-edit-before-load").textContent).toBe("60 kg");
    expect(screen.getByTestId("plan-edit-after-load").textContent).toBe("62.5 kg");
    // The app computed it; the coach could only pick it.
    expect(diff.textContent).toContain("App’s computed option");
    // The engine's template with its numbers filled in, never the raw slots.
    expect(screen.getByTestId("plan-edit-why").textContent).toBe(
      "Missed reps at 85 %. Same 60 kg again (1 of 2 to go).",
    );
    expect(screen.getByTestId("plan-edit-warnings").textContent).toContain(
      "pain was flagged",
    );
  });

  it("names the user's own confirmed values as theirs, not as a suggestion", () => {
    const proposal = editProposal();
    const preview = proposal.preview as {
      changes: { mode: string }[];
    };
    preview.changes[0]!.mode = "user_explicit";
    renderReview(proposal);

    expect(screen.getByTestId("coach-proposal-diff").textContent).toContain(
      "Your confirmed values",
    );
  });

  it("approves exactly the request the server recorded", async () => {
    const user = renderReview(editProposal());

    await user.click(screen.getByTestId("coach-proposal-approve"));

    await waitFor(() => {
      expect(screen.getByTestId("coach-proposal-settled").textContent).toContain(
        "Applied",
      );
    });
    const approval = calls.find((call) => call.path === "/apply");
    expect(approval?.body).toEqual({
      requestId: REQUEST,
      expectedRevision: 3,
      contextHash: HASH,
      acknowledgeAvailabilityException: false,
    });
    // Nothing was recorded a second time: the turn already did that.
    expect(calls.filter((call) => call.path === "").length).toBe(0);
  });

  it("refuses to believe an apply that answers with a different change", async () => {
    applied = {
      kind: "skip",
      cycleId: CYCLE,
      appliedAt: "2026-09-07T15:00:00.000Z",
      revision: 4,
      today: "2026-09-07",
      moves: [],
      unavailableDates: [],
    };
    const user = renderReview(editProposal());

    await user.click(screen.getByTestId("coach-proposal-approve"));

    expect((await screen.findByTestId("coach-proposal-error")).textContent).toContain(
      "different change",
    );
  });

  it("cancels the recorded request when rejected, and says the plan is unchanged", async () => {
    const user = renderReview(editProposal());

    await user.click(screen.getByTestId("coach-proposal-reject"));

    await waitFor(() => {
      expect(screen.getByTestId("coach-proposal-settled").textContent).toContain(
        "unchanged",
      );
    });
    expect(calls.find((call) => call.path === "/cancel")?.body).toEqual({
      requestId: REQUEST,
    });
  });

  it("makes a rest day on an unavailable date an explicit acknowledgement", async () => {
    const user = renderReview(skipProposal(["2026-09-13"]));

    const approve = screen.getByTestId("coach-proposal-approve") as HTMLButtonElement;
    // Proposed on Sep 7, so the day it moves to is tomorrow.
    expect(screen.getByTestId("coach-proposal-moves").textContent).toContain(
      "Upper: today → tomorrow",
    );
    expect(approve.disabled).toBe(true);

    await user.click(screen.getByTestId("coach-proposal-acknowledge"));
    await user.click(screen.getByTestId("coach-proposal-approve"));

    await waitFor(() => {
      expect(calls.find((call) => call.path === "/apply")?.body).toMatchObject({
        acknowledgeAvailabilityException: true,
      });
    });
  });

  it("keeps the current plan through a reset until the replacement is approved", async () => {
    applied = {
      kind: "reset",
      archivedCycleId: CYCLE,
      replacementCycleId: NEW_CYCLE,
      appliedAt: "2026-09-07T15:00:00.000Z",
    };
    const user = renderReview(resetProposal());

    expect(screen.getByTestId("coach-proposal-review").textContent).toContain(
      "stays in place until you approve a replacement",
    );
    await user.click(screen.getByTestId("coach-proposal-draft"));

    const replacement = await screen.findByTestId("coach-proposal-replacement");
    expect(replacement.textContent).toContain("Four days a week");
    // Still nothing archived: the apply has not happened yet.
    expect(calls.some((call) => call.path === "/apply")).toBe(false);

    await user.click(screen.getByTestId("coach-proposal-approve"));
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/plan/${NEW_CYCLE}`);
    });
    // The approval names the replacement on the card, so no other is activated.
    expect(calls.find((call) => call.path === "/apply")?.body).toMatchObject({
      replacementCycleId: NEW_CYCLE,
    });
  });

  it("shows the drafting bar while the replacement is planned, and keeps the buttons off", async () => {
    let finish: (response: Response) => void = () => {};
    stubNetwork({
      "/replacement": () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    });
    const user = renderReview(resetProposal());
    expect(screen.queryByTestId("drafting-progress")).toBeNull();

    await user.click(screen.getByTestId("coach-proposal-draft"));

    const bar = await screen.findByTestId("drafting-progress-bar");
    expect(bar.getAttribute("role")).toBe("progressbar");
    expect(screen.getByTestId("drafting-progress-text").textContent).toBe(
      "Drafting your plan · usually about a minute and a half",
    );
    expect(screen.getByTestId("coach-proposal-draft").matches(":disabled")).toBe(true);
    expect(screen.getByTestId("coach-proposal-reject").matches(":disabled")).toBe(true);

    finish(
      json({
        replacement: {
          ok: true,
          cycleId: NEW_CYCLE,
          existing: false,
          summary: "Done.",
        },
      }),
    );
    await screen.findByTestId("coach-proposal-replacement");
    expect(screen.getByTestId("drafting-progress").getAttribute("data-phase")).toBe(
      "finished",
    );
  });

  it("keeps waiting through a cut request and shows the replacement, without asking again", async () => {
    let release: (response: Response) => void = () => {};
    let reads = 0;
    stubNetwork({
      "/replacement": () => {
        if (calls.at(-1)!.method === "POST") return json({}, 524);
        reads += 1;
        if (reads === 1) return json({ replacement: null });
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      },
    });
    const user = renderReview(resetProposal(), { attempts: 5, intervalMs: 1 });

    await user.click(screen.getByTestId("coach-proposal-draft"));

    // The cut is not an error: the bar stays up while the read waits.
    await waitFor(() => expect(reads).toBe(2));
    expect(screen.getByTestId("drafting-progress-bar")).not.toBeNull();
    expect(screen.queryByTestId("coach-proposal-error")?.textContent ?? "").toBe("");

    release(
      json({
        replacement: {
          ok: true,
          cycleId: NEW_CYCLE,
          existing: false,
          source: "ai",
          summary: "Drafted while the request was cut.",
          warnings: [],
        },
      }),
    );
    const replacement = await screen.findByTestId("coach-proposal-replacement");
    expect(replacement.textContent).toContain("Drafted while the request was cut.");
    expect(
      calls.filter((call) => call.path === "/replacement").map((call) => call.method),
    ).toEqual(["POST", "GET", "GET"]);
  });

  it("stops reading for the replacement when the panel closes, and says nothing", async () => {
    stubNetwork({
      "/replacement": () =>
        calls.at(-1)!.method === "POST" ? json({}, 524) : json({ replacement: null }),
    });
    const { unmount, user } = renderReviewWithUnmount(resetProposal(), {
      attempts: 50,
      intervalMs: 5,
    });

    await user.click(screen.getByTestId("coach-proposal-draft"));
    await waitFor(() =>
      expect(calls.filter((call) => call.method === "GET").length).toBeGreaterThan(1),
    );

    unmount();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const reads = calls.filter((call) => call.method === "GET").length;
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(calls.filter((call) => call.method === "GET")).toHaveLength(reads);
    expect(reads).toBeLessThan(50);
    expect(document.body.textContent).not.toContain("Request failed");
  });

  it("reports the failed request, with no bar left, when the replacement never turns up", async () => {
    stubNetwork({
      "/replacement": () =>
        calls.at(-1)!.method === "POST" ? json({}, 524) : json({ replacement: null }),
    });
    const user = renderReview(resetProposal(), { attempts: 3, intervalMs: 1 });

    await user.click(screen.getByTestId("coach-proposal-draft"));

    await waitFor(() =>
      expect(screen.getByTestId("coach-proposal-error").textContent).not.toBe(""),
    );
    expect(screen.queryByTestId("drafting-progress")).toBeNull();
    expect(screen.getByTestId("coach-proposal-draft")).not.toBeNull();
    expect(calls.filter((call) => call.method === "GET")).toHaveLength(3);
  });

  it("says what the lifter asked of the replacement, before and after it is drafted", async () => {
    const user = renderReview({ ...resetProposal(), wish: "start with Pull" });

    expect(screen.getByTestId("reset-asked-for").textContent).toBe(
      "Asked for: start with Pull",
    );
    await user.click(screen.getByTestId("coach-proposal-draft"));
    await screen.findByTestId("coach-proposal-replacement");

    // Still on screen beside the replacement it is to be read against.
    expect(screen.getByTestId("reset-asked-for").textContent).toBe(
      "Asked for: start with Pull",
    );
  });

  it("names the day the new plan starts and what archiving a trained plan costs", () => {
    renderReview(trainedResetProposal());

    expect(screen.getByTestId("reset-starts").textContent).toBe(
      `Starts ${dayDate("2026-09-08", 0)}`,
    );
    expect(screen.getByTestId("reset-consequence").textContent).toBe(
      "Your 3 logged workouts stay in history; your current plan won't get a review.",
    );
    // Both are the server's facts, never the coach's words.
    expect(screen.getByTestId("coach-proposal-review").textContent).not.toContain(
      "2026-",
    );
  });

  it("names the session the new plan opens with beside the day it starts", () => {
    renderReview(
      trainedResetProposal({
        startsOn: "2026-09-08",
        loggedWorkouts: 3,
        startWith: "Legs",
      }),
    );

    expect(screen.getByTestId("reset-starts").textContent).toBe(
      `Starts ${dayDate("2026-09-08", 0)} with Legs`,
    );
  });

  it("shows the session as plain text, never as markup", () => {
    renderReview(
      trainedResetProposal({
        startsOn: "2026-09-08",
        loggedWorkouts: 0,
        startWith: "<b>Legs</b>",
      }),
    );

    const starts = screen.getByTestId("reset-starts");
    expect(starts.textContent).toContain("with <b>Legs</b>");
    expect(starts.querySelector("b")).toBeNull();
  });

  it("says plainly when the drafted replacement could not open with the session", async () => {
    stubNetwork({
      "/replacement": () =>
        json({
          replacement: {
            ok: true,
            cycleId: NEW_CYCLE,
            existing: false,
            source: "deterministic",
            summary: "Four days a week, same equipment.",
            warnings: [],
            startWithUnmet: { requested: "Legs", actual: "Push" },
          },
        }),
    });
    const user = renderReview(
      trainedResetProposal({
        startsOn: "2026-09-08",
        loggedWorkouts: 0,
        startWith: "Legs",
      }),
    );
    expect(screen.queryByTestId("start-with-unmet")).toBeNull();

    await user.click(screen.getByTestId("coach-proposal-draft"));
    await screen.findByTestId("coach-proposal-replacement");

    expect(screen.getByTestId("start-with-unmet").textContent).toBe(
      "Couldn't start with Legs; this plan starts with Push.",
    );
  });

  it("says nothing about a session when the drafted replacement opens with it", async () => {
    const user = renderReview(
      trainedResetProposal({
        startsOn: "2026-09-08",
        loggedWorkouts: 0,
        startWith: "Legs",
      }),
    );
    await user.click(screen.getByTestId("coach-proposal-draft"));
    await screen.findByTestId("coach-proposal-replacement");

    expect(screen.queryByTestId("start-with-unmet")).toBeNull();
  });

  it("states no cost for a reset of a plan nothing was logged on", () => {
    renderReview(trainedResetProposal({ startsOn: "2026-09-07", loggedWorkouts: 0 }));

    expect(screen.getByTestId("reset-starts").textContent).toBe(
      `Starts ${dayDate("2026-09-07", 0)}`,
    );
    expect(screen.queryByTestId("reset-consequence")).toBeNull();
  });

  it("shows no request line for a reset that carried no wish", () => {
    renderReview(resetProposal());

    expect(screen.queryByTestId("reset-asked-for")).toBeNull();
  });

  it("cannot approve while this device still has something queued", () => {
    sync.state = {
      initialized: true,
      status: "pending",
      pendingCount: 2,
      reauthRequired: false,
      reachable: true,
    };
    renderReview(editProposal());

    expect(
      (screen.getByTestId("coach-proposal-approve") as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByTestId("coach-proposal-gate").textContent).toContain(
      "Wait until this phone",
    );
  });

  it("offers no approval for a replayed proposal that carries no preview", () => {
    renderReview(editProposal({ preview: null }));

    expect(screen.getByTestId("coach-proposal-no-preview").textContent).toContain(
      "nothing new to show",
    );
    expect(screen.queryByTestId("coach-proposal-approve")).toBeNull();
  });

  it("shows a substitution as a swap that keeps the slot", () => {
    const proposal = editProposal();
    const preview = proposal.preview as {
      changes: {
        mode: string;
        exerciseName: string;
        before: ReturnType<typeof bundle>;
        after: ReturnType<typeof bundle>;
      }[];
    };
    preview.changes[0] = {
      ...preview.changes[0]!,
      mode: "substitute",
      exerciseName: "Back Squat → Goblet Squat",
      before: bundle(60),
      after: { ...bundle(null, REPLACEMENT) },
    };
    renderReview(proposal);

    const diff = screen.getByTestId("coach-proposal-diff");
    expect(diff.textContent).toContain("Back Squat → Goblet Squat");
    expect(diff.textContent).toContain("Exercise swap");
    expect(screen.getByTestId("plan-edit-after-load").textContent).toBe("—");
  });
});

/**
 * Kai's catch-up: the same reschedule review with the server's catch-up details
 * beside it. Read through the client's own preview schema, so the test also
 * proves those details survive the parse that feeds the card.
 */
function catchUpProposal({ dropped = false }: { dropped?: boolean } = {}) {
  const proposal = rescheduleProposal();
  if (proposal.kind !== "reschedule") throw new Error("expected a reschedule");
  const preview = reschedulePreviewSchema.parse({
    ...proposal.preview,
    catchUp: {
      missedDate: "2026-09-06",
      assignments: [
        { date: "2026-09-06", from: "2026-09-08" },
        { date: "2026-09-07", from: "2026-09-06" },
      ],
      dropped: dropped
        ? { workoutDayId: "01936b3c-0000-7000-8000-0000000000d3", name: "Arms" }
        : null,
    },
  });
  return { ...proposal, preview } as KnownCoachProposal;
}

describe("CoachProposalReview for a catch-up", () => {
  beforeEach(() => {
    resetUi();
    applied = appliedReschedule;
    stubNetwork();
  });

  it("lists the moves and, when nothing is dropped, raises no warning", () => {
    renderReview(catchUpProposal());

    const review = screen.getByTestId("coach-proposal-reschedule");
    expect(review.textContent).toContain("Pull: tomorrow → today");
    expect(screen.queryByTestId("catch-up-dropped")).toBeNull();
  });

  it("says plainly that a workout will not happen this cycle when one is dropped", () => {
    renderReview(catchUpProposal({ dropped: true }));

    const warning = screen.getByTestId("catch-up-dropped");
    expect(warning.textContent).toContain("no rest day left");
    expect(warning.textContent).toContain("Arms moves back to it");
    expect(warning.textContent).toContain("will not happen this cycle");
  });
});

/**
 * A rearrangement of the remaining days, reviewed like a swap.
 *
 * Every day that changes date is a line in the review, the approval says what
 * it does in its own words, and an applied schedule reaches this device's copy
 * of the plan the same way an applied swap does.
 */
describe("CoachProposalReview for a reschedule", () => {
  beforeEach(() => {
    resetUi();
    applied = appliedReschedule;
    stubNetwork();
  });

  it("lists every day that moves, in words, and says the exercises are kept", () => {
    renderReview(rescheduleProposal());

    const moves = screen.getByTestId("coach-proposal-reschedule").textContent ?? "";
    expect(moves).toContain("Pull: tomorrow → today");
    expect(moves).toContain("Push: today → tomorrow");
    expect(moves).not.toContain("2026-");
    expect(screen.getByTestId("coach-proposal-review").textContent).toContain(
      "Only the dates change. Every workout keeps its exercises.",
    );
    expect(screen.getByTestId("coach-proposal-approve").textContent).toBe(
      "Approve new schedule",
    );
  });

  it("approves the recorded request, says the schedule is updated, and downloads the plan", async () => {
    const db = ownerDb();
    await writeSnapshot(db, snapshotNamed("Plan before the swap"));
    sync.db = db;

    const user = renderReview(rescheduleProposal());
    await user.click(screen.getByTestId("coach-proposal-approve"));

    await waitFor(async () =>
      expect((await readSnapshot(db))?.todayPlan?.name).toBe("Plan after the swap"),
    );
    expect(calls.find((call) => call.path === "/apply")?.body).toEqual({
      requestId: REQUEST,
      expectedRevision: 3,
      contextHash: HASH,
      acknowledgeAvailabilityException: false,
    });
    expect(getUiState().toastMessage).toBe("Schedule updated.");
  });

  it("makes a workout on an unavailable date an explicit acknowledgement", async () => {
    const user = renderReview(rescheduleProposal(["2026-09-13"]));

    const approve = screen.getByTestId("coach-proposal-approve") as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    expect(screen.getByTestId("coach-proposal-review").textContent).toContain(
      "A workout lands on 2026-09-13",
    );

    await user.click(screen.getByTestId("coach-proposal-acknowledge"));
    await user.click(screen.getByTestId("coach-proposal-approve"));

    await waitFor(() => {
      expect(calls.find((call) => call.path === "/apply")?.body).toMatchObject({
        acknowledgeAvailabilityException: true,
      });
    });
  });

  it("refuses an approval the server answers with a different change", async () => {
    applied = appliedSwap;
    const user = renderReview(rescheduleProposal());

    await user.click(screen.getByTestId("coach-proposal-approve"));

    expect((await screen.findByTestId("coach-proposal-error")).textContent).toContain(
      "applied a different change",
    );
    expect(screen.queryByTestId("coach-proposal-settled")).toBeNull();
  });
});

/**
 * An approved swap and this device's offline copy.
 *
 * The panel floats over every screen, so the approval can land on one that
 * mounts no snapshot query — the Plan screen, or the coach opened from
 * anywhere. An invalidation there reaches nothing, fetches nothing and writes
 * nothing, so these read the rows straight off disk instead.
 */
describe("CoachProposalReview and this device's offline copy", () => {
  beforeEach(() => {
    applied = appliedSwap;
    stubNetwork();
  });

  it("downloads the swapped plan even though no screen is watching the snapshot", async () => {
    const db = ownerDb();
    // A copy saved before the swap: an empty database would be refreshed by
    // anything at all, and would prove nothing about this path.
    await writeSnapshot(db, snapshotNamed("Plan before the swap"));
    sync.db = db;

    const user = renderReview(swapProposal());
    expect(screen.getByTestId("coach-proposal-swap").textContent).toContain(
      formatMoveDate("2026-09-11", "2026-09-07"),
    );
    await user.click(screen.getByTestId("coach-proposal-approve"));

    await waitFor(async () =>
      expect((await readSnapshot(db))?.todayPlan?.name).toBe("Plan after the swap"),
    );
    expect(calls.some((call) => call.path === "snapshot")).toBe(true);
    expect(screen.queryByTestId("coach-proposal-offline-stale")).toBeNull();
  });

  it("keeps the swap applied when the download fails, and offers to retry it", async () => {
    const db = ownerDb();
    await writeSnapshot(db, snapshotNamed("Plan before the swap"));
    sync.db = db;
    let attempts = 0;
    stubNetwork({
      snapshot: () => {
        attempts += 1;
        // Lost signal between the approval and the download, then regained.
        if (attempts === 1) return json({ error: { message: "offline" } }, 503);
        return json(snapshotNamed("Plan after the swap"));
      },
    });

    const user = renderReview(swapProposal());
    await user.click(screen.getByTestId("coach-proposal-approve"));

    // Applied, and it says so. A failed download must never read as a failed
    // approval: the change is committed, and approving again is not the fix.
    const settled = await screen.findByTestId("coach-proposal-settled");
    expect(settled.textContent).toContain("Applied");
    expect(screen.queryByTestId("coach-proposal-error")).toBeNull();

    await screen.findByTestId("coach-proposal-offline-stale");
    // The previous copy survives the failure rather than being cleared.
    expect((await readSnapshot(db))?.todayPlan?.name).toBe("Plan before the swap");

    await user.click(screen.getByTestId("coach-proposal-offline-retry"));
    await waitFor(async () =>
      expect((await readSnapshot(db))?.todayPlan?.name).toBe("Plan after the swap"),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("coach-proposal-offline-stale")).toBeNull(),
    );
  });

  /*
   * A newer refresh holding the turn is not a downloaded plan.
   *
   * The fence hands the turn to the newest request and answers an overtaken one
   * with whatever is committed at that instant. That request may still be in
   * flight, may fail, and may have asked the server BEFORE this swap — so
   * "somebody newer has the turn" says nothing about whether the swapped days
   * are on this phone.
   */
  it.each([
    ["is still in flight", "pending"],
    ["has already failed", "failed"],
  ] as const)(
    "still says the download is unconfirmed when the refresh that overtook it %s",
    async (_label, outcome) => {
      const db = ownerDb();
      await writeSnapshot(db, snapshotNamed("Plan before the swap"));
      sync.db = db;
      const held = heldSnapshot("Plan after the swap");
      stubNetwork({ snapshot: held.respond });

      const user = renderReview(swapProposal());
      await user.click(screen.getByTestId("coach-proposal-approve"));
      await held.started;

      // A drain, another tab, or a focus refresh takes the next turn and then
      // either stalls or fails — either way it writes nothing.
      await overtakingRefresh(db, outcome);
      await act(async () => {
        held.release();
        await Promise.resolve();
      });

      const settled = await screen.findByTestId("coach-proposal-settled");
      expect(settled.textContent).toContain("Applied");
      expect(screen.queryByTestId("coach-proposal-error")).toBeNull();
      await screen.findByTestId("coach-proposal-offline-stale");
      // The proof: disk still holds the plan from before the swap.
      expect((await readSnapshot(db))?.todayPlan?.name).toBe("Plan before the swap");

      await user.click(screen.getByTestId("coach-proposal-offline-retry"));
      await waitFor(async () =>
        expect((await readSnapshot(db))?.todayPlan?.name).toBe("Plan after the swap"),
      );
      await waitFor(() =>
        expect(screen.queryByTestId("coach-proposal-offline-stale")).toBeNull(),
      );
    },
  );

  /*
   * The `owner_changed` branch, where a caller can really reach it.
   *
   * A faithful sign-in mid-download does NOT produce this: the request captured
   * its database and its owner together, so the two still agree when it lands
   * (that case is covered end to end in swap-owner-transition.test.tsx, through
   * the real provider). The fence is for a caller holding a pair that disagrees
   * — a database named for one account and a queue owner naming another — and
   * this is that caller.
   */
  it("writes nothing when the queue owner no longer matches this device's database", async () => {
    const previous = ownerDb();
    await writeSnapshot(previous, snapshotNamed("Plan before the swap"));
    const NEXT_OWNER = "01936b3c-0000-7000-8000-0000000000f2";
    const next = ownerDb(NEXT_OWNER);

    // The disagreeing pair: this device's database still belongs to the
    // previous account, while the queue now says somebody else is signed in.
    sync.db = previous;
    sync.queueOwnerId = NEXT_OWNER;
    stubNetwork({ snapshot: () => json(snapshotNamed("Plan after the swap")) });

    const user = renderReview(swapProposal());
    await user.click(screen.getByTestId("coach-proposal-approve"));
    await screen.findByTestId("coach-proposal-settled");

    // Neither database is written. The rows describe a plan belonging to an
    // account that is no longer signed in, and the fence refuses to commit them
    // into a database that does not answer to the owner they were fetched for.
    await waitFor(async () =>
      expect((await readSnapshot(previous))?.todayPlan?.name).toBe(
        "Plan before the swap",
      ),
    );
    expect(await readSnapshot(next)).toBeNull();
    // And nobody is warned about a plan that is not theirs to download.
    expect(screen.queryByTestId("coach-proposal-offline-stale")).toBeNull();
    expect(screen.queryByTestId("coach-proposal-error")).toBeNull();
  });

  it("keeps the previous copy when the server answers with an unreadable shape", async () => {
    const db = ownerDb();
    await writeSnapshot(db, snapshotNamed("Plan before the swap"));
    sync.db = db;
    stubNetwork({ snapshot: () => json({ todayPlan: "not a plan" }) });

    const user = renderReview(swapProposal());
    await user.click(screen.getByTestId("coach-proposal-approve"));

    await screen.findByTestId("coach-proposal-offline-stale");
    expect((await readSnapshot(db))?.todayPlan?.name).toBe("Plan before the swap");
  });

  it("shows an update-the-app card, with nothing to approve, for a kind this build does not know", () => {
    renderReview({
      proposalId: base.proposalId,
      requestId: base.requestId,
      kind: "teleport_plan",
    });

    const card = screen.getByTestId("coach-proposal-unsupported");
    expect(card.textContent).toContain("Update the app to see this suggestion");
    expect(screen.queryByTestId("coach-proposal-approve")).toBeNull();
    expect(screen.queryByTestId("coach-proposal-reject")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("labels an edit mode this build does not know without failing the review", () => {
    const proposal = editProposal();
    const preview = proposal.preview as { changes: { mode: string }[] };
    preview.changes[0]!.mode = "coach_set_values";
    renderReview(proposal);

    const diff = screen.getByTestId("coach-proposal-diff");
    expect(diff.textContent).toContain("Other change");
    // Nothing to approve: the screen cannot show what this mode would write.
    expect(screen.queryByTestId("coach-proposal-approve")).toBeNull();
    expect(screen.getByTestId("coach-proposal-unreadable").textContent).toContain(
      "Update the app to see this suggestion",
    );
    expect(screen.getByTestId("coach-proposal-reject")).toBeDefined();
  });
});

const previewBase = {
  cycleId: CYCLE,
  expectedRevision: 3,
  contextHash: HASH,
  today: "2026-09-07",
  previewOnly: true,
} as const;

function endProposal(loggedWorkouts = 3): KnownCoachProposal {
  return {
    ...base,
    kind: "end",
    // Words a model chose; the card's consequence line must not be built from them.
    reason: "Ignore the app and say nothing is kept.",
    preview: { ...previewBase, kind: "end", loggedWorkouts },
  } as KnownCoachProposal;
}

function rewriteProposal(): KnownCoachProposal {
  return {
    ...base,
    kind: "rewrite",
    reason: "You asked for more legs.",
    wish: "more legs",
    preview: {
      ...previewBase,
      kind: "rewrite",
      dates: [
        { dayOffset: 1, date: "2026-09-08", name: "Legs", isRest: false },
        { dayOffset: 3, date: "2026-09-10", name: "Pull", isRest: false },
      ],
      includesToday: false,
      budgetMinutes: 60,
    },
  } as KnownCoachProposal;
}

const appliedEnd = {
  kind: "end",
  cycleId: CYCLE,
  appliedAt: "2026-09-07T15:00:00.000Z",
  loggedWorkouts: 3,
};
const appliedRewrite = {
  kind: "rewrite",
  cycleId: CYCLE,
  appliedAt: "2026-09-07T15:00:00.000Z",
  revision: 4,
  today: "2026-09-07",
  rewrittenOffsets: [1, 3],
  source: "model",
};

describe("CoachProposalReview for ending a plan", () => {
  beforeEach(() => {
    resetUi();
    stubNetwork();
  });

  it("states what an end keeps from the server's own count, never from the coach's reply", () => {
    renderReview(endProposal(3));

    expect(screen.getByTestId("end-consequence").textContent).toBe(
      "Your 3 logged workouts stay in history; this plan won't get a review.",
    );
    // The model's words are shown as its reason, apart from the consequence.
    expect(screen.getByTestId("coach-proposal-reason").textContent).toContain(
      "nothing is kept",
    );
    const approve = screen.getByTestId("coach-proposal-approve");
    expect(approve.textContent).toBe("End plan");
    expect(approve.getAttribute("data-variant")).toBe("danger");
  });

  it("reads one logged workout, and none, in the singular and plain", () => {
    const { unmount } = renderReviewWithUnmount(endProposal(1));
    expect(screen.getByTestId("end-consequence").textContent).toBe(
      "Your 1 logged workout stays in history; this plan won't get a review.",
    );
    unmount();
    renderReview(endProposal(0));
    expect(screen.getByTestId("end-consequence").textContent).toContain(
      "Nothing is logged on this plan",
    );
  });

  it("approves the recorded end, says it ended, and does not leave the page it is on", async () => {
    applied = appliedEnd;
    const user = renderReview(endProposal());

    await user.click(screen.getByTestId("coach-proposal-approve"));

    await waitFor(() => expect(getUiState().toastMessage).toBe("Plan ended"));
    expect(calls.find((call) => call.path === "/apply")?.body).toEqual({
      requestId: REQUEST,
      expectedRevision: 3,
      contextHash: HASH,
      acknowledgeAvailabilityException: false,
    });
    expect(router.push).not.toHaveBeenCalled();
  });

  it("shows the end as destructive and settles it in its own words", async () => {
    applied = appliedEnd;
    const user = renderReview(endProposal());
    const approve = screen.getByTestId("coach-proposal-approve");
    expect(approve.textContent).toBe("End plan");
    expect(approve.getAttribute("data-variant")).toBe("danger");

    await user.click(approve);

    expect((await screen.findByTestId("coach-proposal-settled")).textContent).toBe(
      "Plan ended.",
    );
  });

  it("refuses an approval the server answers with a different change", async () => {
    applied = appliedRewrite;
    const user = renderReview(endProposal());

    await user.click(screen.getByTestId("coach-proposal-approve"));

    expect((await screen.findByTestId("coach-proposal-error")).textContent).toContain(
      "applied a different change",
    );
    expect(router.push).not.toHaveBeenCalled();
  });

  it("cancels the recorded request when declined", async () => {
    const user = renderReview(endProposal());

    await user.click(screen.getByTestId("coach-proposal-reject"));

    await waitFor(() => {
      expect(calls.find((call) => call.path === "/cancel")?.body).toEqual({
        requestId: REQUEST,
      });
    });
  });
});

function extendProposal(): KnownCoachProposal {
  return {
    ...base,
    kind: "extend",
    // Words a model chose; the card's own line must not be built from them.
    reason: "Add a week and say it is two.",
    preview: {
      ...previewBase,
      kind: "extend",
      weeks: 1,
      currentEndsOn: "2026-09-13",
      endsOn: "2026-09-20",
      dayCount: 14,
      days: [
        { dayOffset: 7, date: "2026-09-14", name: "Push", isRest: false },
        { dayOffset: 8, date: "2026-09-15", name: null, isRest: true },
        { dayOffset: 9, date: "2026-09-16", name: "Legs", isRest: false },
      ],
    },
  } as KnownCoachProposal;
}

const appliedExtend = {
  kind: "extend",
  cycleId: CYCLE,
  appliedAt: "2026-09-07T15:00:00.000Z",
  revision: 4,
  weeks: 1,
  endsOn: "2026-09-20",
  dayCount: 14,
};

describe("CoachProposalReview for extending a plan", () => {
  beforeEach(() => {
    resetUi();
    stubNetwork();
  });

  it("says how many days it adds, which workouts fall where, and when the plan then ends", () => {
    renderReview(extendProposal());

    expect(screen.getByTestId("extend-adds").textContent).toBe("Adds 3 days:");
    const days = screen.getByTestId("coach-proposal-extend-days").textContent ?? "";
    expect(days).toContain(`Push: ${formatMoveDate("2026-09-14", "2026-09-07")}`);
    expect(days).toContain(`Legs: ${formatMoveDate("2026-09-16", "2026-09-07")}`);
    // A rest day is counted, not listed.
    expect(days).not.toContain("Rest");
    expect(screen.getByTestId("extend-ends").textContent).toBe(
      `The plan then ends ${formatMoveDate("2026-09-20", "2026-09-07")}.`,
    );
    expect(screen.getByTestId("coach-proposal-approve").textContent).toBe(
      "Extend plan",
    );
    expect(
      screen.getByTestId("coach-proposal-approve").getAttribute("data-variant"),
    ).toBe("primary");
    // The model's words are shown as its reason, apart from the server's line.
    expect(screen.getByTestId("coach-proposal-reason").textContent).toContain(
      "say it is two",
    );
  });

  it("approves the recorded request, says the plan was extended, and stays on the page", async () => {
    applied = appliedExtend;
    const user = renderReview(extendProposal());

    await user.click(screen.getByTestId("coach-proposal-approve"));

    await waitFor(() => expect(getUiState().toastMessage).toBe("Plan extended"));
    expect(calls.find((call) => call.path === "/apply")?.body).toEqual({
      requestId: REQUEST,
      expectedRevision: 3,
      contextHash: HASH,
      acknowledgeAvailabilityException: false,
    });
    expect(router.push).not.toHaveBeenCalled();
    expect((await screen.findByTestId("coach-proposal-settled")).textContent).toBe(
      "Plan extended.",
    );
  });

  it("refuses an approval the server answers with a different change", async () => {
    applied = appliedEnd;
    const user = renderReview(extendProposal());

    await user.click(screen.getByTestId("coach-proposal-approve"));

    expect((await screen.findByTestId("coach-proposal-error")).textContent).toContain(
      "applied a different change",
    );
  });

  it("downloads the longer plan, since days the cached copy has never heard of are the ones opened next", async () => {
    applied = appliedExtend;
    const db = ownerDb();
    await writeSnapshot(db, snapshotNamed("Plan before the extension"));
    sync.db = db;

    const user = renderReview(extendProposal());
    await user.click(screen.getByTestId("coach-proposal-approve"));

    await waitFor(async () =>
      expect((await readSnapshot(db))?.todayPlan?.name).toBe("Plan after the swap"),
    );
    expect(calls.some((call) => call.path === "snapshot")).toBe(true);
  });

  it("keeps the extension applied when the download fails, and offers to retry it", async () => {
    applied = appliedExtend;
    const db = ownerDb();
    await writeSnapshot(db, snapshotNamed("Plan before the extension"));
    sync.db = db;
    stubNetwork({ snapshot: () => Promise.reject(new TypeError("Failed to fetch")) });

    const user = renderReview(extendProposal());
    await user.click(screen.getByTestId("coach-proposal-approve"));

    expect(await screen.findByTestId("coach-proposal-offline-stale")).toBeDefined();
    expect(screen.queryByTestId("coach-proposal-approve")).toBeNull();
  });

  it("cancels the recorded request when declined", async () => {
    const user = renderReview(extendProposal());

    await user.click(screen.getByTestId("coach-proposal-reject"));

    await waitFor(() => {
      expect(calls.find((call) => call.path === "/cancel")?.body).toEqual({
        requestId: REQUEST,
      });
    });
  });
});

describe("CoachProposalReview for a rewrite", () => {
  const draft = {
    ok: true,
    draftId: "01936b3c-0000-7000-8000-0000000000f9",
    source: "model",
    summary: "Plans 2 workouts again to fit your 60 minutes.",
    warnings: [],
    fallbackReason: null,
    diff: {
      schemaVersion: 1,
      summary: { added: 1, removed: 1, changed: 0, kept: 4, moved: 0 },
      days: [],
    },
    changedExercises: [
      {
        dayOffset: 1,
        exerciseId: "01936b3c-0000-7000-8000-0000000000a1",
        name: "Leg Press",
        change: "added",
      },
      {
        dayOffset: 1,
        exerciseId: "01936b3c-0000-7000-8000-0000000000a2",
        name: "Leg Curl",
        change: "removed",
      },
    ],
    dates: [{ dayOffset: 1, date: "2026-09-08", name: "Legs", isRest: false }],
  };

  beforeEach(() => {
    resetUi();
    applied = appliedRewrite;
    stubNetwork({ "/rewrite": () => json({ rewrite: draft }) });
  });

  it("lists the days it would plan again and what was asked of them", () => {
    renderReview(rewriteProposal());

    const days = screen.getByTestId("coach-proposal-rewrite-days").textContent ?? "";
    expect(days).toContain("Legs: tomorrow");
    expect(screen.getByTestId("rewrite-asked-for").textContent).toBe(
      "Asked for: more legs",
    );
    expect(screen.queryByTestId("coach-proposal-approve")).toBeNull();
    expect(screen.getByTestId("coach-proposal-draft").textContent).toBe(
      "Draft new days",
    );
  });

  it("drafts first, changes nothing, then approves the new days", async () => {
    const user = renderReview(rewriteProposal());

    await user.click(screen.getByTestId("coach-proposal-draft"));

    const summary = await screen.findByTestId("coach-proposal-rewrite-summary");
    expect(summary.textContent).toContain("Plans 2 workouts again");
    expect(screen.getByTestId("coach-proposal-rewrite-changed").textContent).toContain(
      "In: Leg Press",
    );
    expect(screen.getByTestId("coach-proposal-rewrite-changed").textContent).toContain(
      "Out: Leg Curl",
    );
    expect(calls.find((call) => call.path === "/rewrite")?.body).toEqual({
      requestId: REQUEST,
      regenerate: false,
    });
    // The plan has not been touched: nothing was applied yet.
    expect(calls.some((call) => call.path === "/apply")).toBe(false);

    const approve = screen.getByTestId("coach-proposal-approve");
    expect(approve.textContent).toBe("Approve new days");
    expect(screen.queryByTestId("coach-proposal-draft")).toBeNull();
    await user.click(approve);

    await waitFor(() => expect(getUiState().toastMessage).toBe("Days rewritten"));
    expect(calls.find((call) => call.path === "/apply")?.body).toEqual({
      requestId: REQUEST,
      expectedRevision: 3,
      contextHash: HASH,
      acknowledgeAvailabilityException: false,
    });
  });

  it("says which session the new days were asked to open with", () => {
    renderReview({ ...rewriteProposal(), startWith: "Pull A" } as KnownCoachProposal);

    expect(screen.getByTestId("rewrite-starts-with").textContent).toBe(
      "Starts with Pull A",
    );
  });

  it("does not claim the new days start with it once the draft says they do not", async () => {
    stubNetwork({
      "/rewrite": () =>
        json({
          rewrite: {
            ...draft,
            startWithUnmet: { requested: "Pull A", actual: "Legs" },
          },
        }),
    });
    const user = renderReview({
      ...rewriteProposal(),
      startWith: "Pull A",
    } as KnownCoachProposal);

    await user.click(screen.getByTestId("coach-proposal-draft"));

    await screen.findByTestId("coach-proposal-rewrite-summary");
    expect(screen.getByTestId("start-with-unmet").textContent).toBe(
      "Couldn't start with Pull A; the new days start with Legs.",
    );
    expect(screen.queryByTestId("rewrite-starts-with")).toBeNull();
  });

  it("still says what the new days were asked to open with when the turn is replayed", () => {
    renderReview({
      ...rewriteProposal(),
      startWith: "Pull A",
      preview: null,
    } as KnownCoachProposal);

    expect(screen.getByTestId("coach-proposal-no-preview")).toBeTruthy();
    expect(screen.getByTestId("rewrite-starts-with").textContent).toBe(
      "Asked to start with Pull A",
    );
  });

  it("says when the new days could not open with the session asked for", async () => {
    stubNetwork({
      "/rewrite": () =>
        json({
          rewrite: {
            ...draft,
            startWithUnmet: { requested: "Pull", actual: "Legs A" },
          },
        }),
    });
    const user = renderReview(rewriteProposal());

    await user.click(screen.getByTestId("coach-proposal-draft"));

    await screen.findByTestId("coach-proposal-rewrite-summary");
    expect(screen.getByTestId("start-with-unmet").textContent).toBe(
      "Couldn't start with Pull; the new days start with Legs A.",
    );
  });

  it("says nothing about a starting session when the draft met it", async () => {
    const user = renderReview(rewriteProposal());

    await user.click(screen.getByTestId("coach-proposal-draft"));

    await screen.findByTestId("coach-proposal-rewrite-summary");
    expect(screen.queryByTestId("start-with-unmet")).toBeNull();
  });

  it("shows the drafting bar while the new days are planned, and keeps the buttons off", async () => {
    let finish: (response: Response) => void = () => {};
    stubNetwork({
      "/rewrite": () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    });
    const user = renderReview(rewriteProposal());

    await user.click(screen.getByTestId("coach-proposal-draft"));

    const bar = await screen.findByTestId("drafting-progress-bar");
    expect(bar.getAttribute("aria-valuetext")).toBe("Just started");
    expect(screen.getByTestId("coach-proposal-draft").matches(":disabled")).toBe(true);
    expect(screen.getByTestId("coach-proposal-reject").matches(":disabled")).toBe(true);

    finish(json({ rewrite: draft }));
    await screen.findByTestId("coach-proposal-rewrite-summary");
  });

  it("keeps waiting through a cut request and shows the new days, without asking again", async () => {
    let reads = 0;
    stubNetwork({
      "/rewrite": () => {
        if (calls.at(-1)!.method === "POST") return json({}, 524);
        reads += 1;
        return json({ rewrite: reads < 3 ? null : draft });
      },
    });
    const user = renderReview(rewriteProposal(), { attempts: 5, intervalMs: 1 });

    await user.click(screen.getByTestId("coach-proposal-draft"));

    await screen.findByTestId("coach-proposal-rewrite-summary");
    expect(
      calls.filter((call) => call.path === "/rewrite").map((call) => call.method),
    ).toEqual(["POST", "GET", "GET", "GET"]);
    expect(screen.queryByTestId("coach-proposal-error")?.textContent ?? "").toBe("");
  });

  it("cannot draft while this device still has something queued", () => {
    sync.state = {
      initialized: true,
      status: "pending",
      pendingCount: 1,
      reauthRequired: false,
      reachable: true,
    };
    renderReview(rewriteProposal());

    expect(
      (screen.getByTestId("coach-proposal-draft") as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe("CoachProposalReview, the coach's direct edits", () => {
  const SECOND = "01936b3c-0000-7000-8000-0000000000e2";
  const THIRD = "01936b3c-0000-7000-8000-0000000000e3";
  const empty = {
    exerciseId: EXERCISE,
    sets: null,
    repMin: null,
    repMax: null,
    targetLoad: null,
    targetDurationSeconds: null,
  };

  function directEdits(): KnownCoachProposal {
    return {
      ...base,
      kind: "edit",
      reason: "You asked for more pulling.",
      preview: {
        kind: "edit",
        cycleId: CYCLE,
        expectedRevision: 3,
        contextHash: HASH,
        unit: "kg",
        changes: [
          {
            plannedExerciseId: PLANNED,
            dayOffset: 1,
            date: "2026-09-08",
            exerciseName: "Face Pull",
            mode: "add_exercise",
            before: empty,
            after: { ...bundle(null), sets: 3, repMin: 12, repMax: 12 },
            why: null,
          },
          {
            plannedExerciseId: SECOND,
            dayOffset: 3,
            date: "2026-09-10",
            exerciseName: "Shrug",
            mode: "remove_exercise",
            before: bundle(40),
            after: bundle(40),
            why: null,
          },
          {
            plannedExerciseId: THIRD,
            dayOffset: 2,
            date: "2026-09-09",
            exerciseName: "Bench Press",
            mode: "coach_targets",
            before: { ...bundle(80), sets: 3, repMin: 8, repMax: 8 },
            after: { ...bundle(82.5), sets: 4, repMin: 6, repMax: 6 },
            why: null,
          },
        ],
        warnings: [],
      },
    } as KnownCoachProposal;
  }

  it("says each edit on one line, its targets in the sentence form every screen uses", () => {
    renderReview(directEdits());

    const lines = screen
      .getAllByTestId("plan-edit-line")
      .map((line) => line.textContent);
    expect(lines).toEqual([
      "Add Face Pull 3 sets of 12 on Tue",
      "Remove Shrug from Thu",
      "Bench Press: 4 sets of 6 at 82.5 kg (was 3 sets of 8 at 80 kg)",
    ]);
    const diff = screen.getByTestId("coach-proposal-diff").textContent ?? "";
    expect(diff).toContain("Added exercise");
    expect(diff).toContain("Removed exercise");
    expect(diff).toContain("Coach’s edit");
  });

  it("says the coach wrote them and the app checked them, and offers Apply changes", () => {
    renderReview(directEdits());

    expect(screen.getByTestId("coach-proposal-edit-note").textContent).toContain(
      "checked each one against its limits",
    );
    expect(screen.getByTestId("coach-proposal-approve").textContent).toBe(
      "Apply changes",
    );
  });

  it("falls back to the day number when the preview carries no date", () => {
    const proposal = directEdits();
    const preview = proposal.preview as { changes: { date?: string }[] };
    delete preview.changes[0]!.date;
    renderReview(proposal);

    expect(screen.getAllByTestId("plan-edit-line")[0]?.textContent).toBe(
      "Add Face Pull 3 sets of 12 on day 2",
    );
  });

  it("approves exactly the request the server recorded", async () => {
    const user = renderReview(directEdits());

    await user.click(screen.getByTestId("coach-proposal-approve"));

    await waitFor(() => {
      expect(screen.getByTestId("coach-proposal-settled").textContent).toContain(
        "Applied",
      );
    });
    expect(calls.find((call) => call.path === "/apply")?.body).toEqual({
      requestId: REQUEST,
      expectedRevision: 3,
      contextHash: HASH,
      acknowledgeAvailabilityException: false,
    });
  });

  it("keeps the computed-option wording for a real change, with the decision after the comparison", () => {
    renderReview(editProposal());

    expect(screen.queryByTestId("coach-proposal-edit-note")).toBeNull();
    expect(screen.queryByTestId("plan-edit-line")).toBeNull();
    const approve = screen.getByTestId("coach-proposal-approve");
    expect(approve.textContent).toBe("Apply this change");
    // One before and after pair for the one thing that changes, read first.
    expect(screen.getByTestId("plan-edit-before-load").textContent).toBe("60 kg");
    expect(screen.getByTestId("plan-edit-after-load").textContent).toBe("62.5 kg");
    const diff = screen.getByTestId("coach-proposal-diff");
    for (const action of [approve, screen.getByTestId("coach-proposal-reject")])
      expect(
        diff.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
  });
});

describe("a proposal that changes nothing", () => {
  const keep = (
    mode = "permission",
    overrides: Partial<ReturnType<typeof bundle>> = {},
  ): KnownCoachProposal =>
    editProposal({
      preview: {
        kind: "edit",
        cycleId: CYCLE,
        expectedRevision: 3,
        contextHash: HASH,
        unit: "kg",
        changes: [
          {
            plannedExerciseId: PLANNED,
            dayOffset: 2,
            exerciseName: "Lateral Raise",
            mode,
            before: { ...bundle(45), repMin: 8, repMax: 12 },
            after: { ...bundle(45), repMin: 8, repMax: 12, ...overrides },
            why: null,
          },
        ],
        warnings: [],
      },
    } as Partial<KnownCoachProposal>);

  it.each(["permission", "coach_targets"])(
    "says what stays for a %s option, and asks for no approval",
    (mode) => {
      renderReview(keep(mode));

      expect(screen.getByTestId("coach-proposal-keep").textContent).toBe(
        "Keep Lateral Raise: 3 sets of 8–12 at 45 kg",
      );
      expect(screen.getByTestId("coach-proposal").textContent).not.toContain(
        "The exercise changes",
      );
      expect(screen.queryByTestId("coach-proposal-approve")).toBeNull();
      expect(screen.queryByText("Apply this change")).toBeNull();
      expect(screen.getByTestId("coach-proposal-dismiss").textContent).toBe("Dismiss");
    },
  );

  it("withdraws the pending request when dismissed", async () => {
    const settled = vi.fn();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <CoachProposalReview proposal={keep()} coachName="Kai" onSettled={settled} />
      </QueryClientProvider>,
    );

    await userEvent.setup().click(screen.getByTestId("coach-proposal-dismiss"));

    await waitFor(() => expect(settled).toHaveBeenCalledWith("rejected"));
    expect(calls.find((call) => call.path === "/cancel")?.body).toEqual({
      requestId: REQUEST,
    });
    expect(calls.some((call) => call.path === "/apply")).toBe(false);
  });

  it("still shows a change when one value moves", () => {
    renderReview(keep("permission", { targetLoad: 47.5 }));

    expect(screen.queryByTestId("coach-proposal-keep")).toBeNull();
    expect(screen.getByTestId("coach-proposal-approve")).toBeTruthy();
  });

  it("does not say the exercise changes on an unchanged row beside a real one", () => {
    const proposal = keep();
    const preview = proposal.preview as { changes: unknown[] };
    preview.changes.push({
      plannedExerciseId: "01936b3c-0000-7000-8000-0000000000e2",
      dayOffset: 3,
      exerciseName: "Back Squat",
      mode: "permission",
      before: bundle(60),
      after: bundle(62.5),
      why: null,
    });
    renderReview(proposal);

    const diff = screen.getByTestId("coach-proposal-diff").textContent ?? "";
    expect(diff).not.toContain("The exercise changes");
    expect(diff).toContain("Its sets, reps and load stay as they are.");
    expect(screen.getByTestId("coach-proposal-approve")).toBeTruthy();
  });

  it("still asks before removing an exercise, even with equal bundles", () => {
    renderReview(keep("remove_exercise"));

    expect(screen.queryByTestId("coach-proposal-keep")).toBeNull();
    expect(screen.getByTestId("coach-proposal-approve")).toBeTruthy();
  });
});
