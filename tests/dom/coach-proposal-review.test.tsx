import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CoachProposalReview } from "@/features/coach/coach-proposal-review";
import type { CoachProposal } from "@/lib/coach/coach-client";

/**
 * Reviewing a coach proposal. What is worth pinning: the diff shows the values
 * about to be written and where each came from, approval names exactly the
 * request the server recorded, rejecting cancels it and says the plan is
 * unchanged, a rest-day exception has to be acknowledged in so many words, a
 * device with anything queued cannot approve at all, and a proposal with no
 * preview offers no approval — only a way to look at the plan.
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
const sync = vi.hoisted(() => ({
  db: null,
  queueOwnerId: "coach-owner" as string | null,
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

function editProposal(overrides: Partial<CoachProposal> = {}): CoachProposal {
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
          why: ["linear", 2.5],
        },
      ],
      warnings: ["Back Squat: pain was flagged last time."],
    },
    ...overrides,
  } as CoachProposal;
}

function skipProposal(unavailableDates: string[] = []): CoachProposal {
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
  } as CoachProposal;
}

function resetProposal(): CoachProposal {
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
      keepsCurrentPlan: true,
      requiresReplacementApproval: true,
    },
  } as CoachProposal;
}

type Call = { path: string; body: Record<string, unknown> };
let calls: Call[] = [];
let applied: unknown;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubNetwork(overrides: Record<string, () => Response> = {}) {
  const responses: Record<string, () => Response> = {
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
      const path = url.replace(`/api/cycles/${CYCLE}/changes`, "");
      calls.push({
        path,
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {},
      });
      return Promise.resolve(responses[path]!());
    }),
  );
}

function renderReview(proposal: CoachProposal) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <CoachProposalReview proposal={proposal} coachName="Kai" />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

beforeEach(() => {
  calls = [];
  router.refresh.mockClear();
  router.push.mockClear();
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
    expect(screen.getByTestId("plan-edit-why").textContent).toContain("linear");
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
    expect(screen.getByTestId("coach-proposal-moves").textContent).toContain(
      "2026-09-08",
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
      "Finish syncing",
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
