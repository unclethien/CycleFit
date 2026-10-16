import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ResetPlanControl } from "@/features/cycles/reset-plan-control";

/**
 * "Reset plan" on an active cycle's page. The current plan is never touched by
 * anything on this screen except the final approval, so the tests follow the
 * requests: nothing but preview before the user confirms, a replacement drafted
 * against the recorded request, approval naming that request, and cancel
 * discarding the draft.
 */

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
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

const sync = vi.hoisted(() => ({
  db: null,
  queueOwnerId: "reset-owner" as string | null,
  state: {
    initialized: true,
    status: "saved" as string,
    pendingCount: 0,
    reauthRequired: false,
    reachable: true,
  },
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

const CYCLE_ID = "01936b3c-0000-7000-8000-0000000000c2";
const REPLACEMENT_ID = "01936b3c-0000-7000-8000-0000000000c3";
const HASH = "b".repeat(64);

const RESET_PREVIEW = {
  cycleId: CYCLE_ID,
  expectedRevision: 1,
  contextHash: HASH,
  today: "2026-09-07",
  previewOnly: true,
  kind: "reset",
  currentStartsOn: "2026-09-07",
  currentEndsOn: "2026-09-20",
  startsOn: "2026-09-07",
  loggedWorkouts: 0,
  keepsCurrentPlan: true,
  requiresReplacementApproval: true,
};

let sent: { url: string; body: Record<string, unknown> }[] = [];
let responses: Record<string, () => Response>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubNetwork(overrides: Partial<typeof responses> = {}) {
  responses = {
    "/preview": () => json({ preview: RESET_PREVIEW }),
    "": () =>
      json({
        replayed: false,
        request: {
          requestId: sent.at(-1)!.body.requestId,
          kind: "reset",
          status: "pending",
        },
      }),
    "/replacement": () =>
      json({
        replacement: {
          ok: true,
          cycleId: REPLACEMENT_ID,
          existing: false,
          source: "deterministic",
          summary: "Three full-body days a week.",
          warnings: ["No carries with the equipment on hand."],
        },
      }),
    "/apply": () =>
      json({
        replayed: false,
        result: {
          kind: "reset",
          archivedCycleId: CYCLE_ID,
          replacementCycleId: REPLACEMENT_ID,
          appliedAt: "2026-09-07T15:00:00.000Z",
        },
      }),
    "/cancel": () =>
      json({ ok: true, status: "cancelled", discardedCycleId: REPLACEMENT_ID }),
    ...overrides,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      sent.push({ url, body });
      const path = url.replace(`/api/cycles/${CYCLE_ID}/changes`, "");
      return Promise.resolve(responses[path]!());
    }),
  );
}

function renderControl(aiEnabled = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ResetPlanControl cycleId={CYCLE_ID} revision={1} aiEnabled={aiEnabled} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  sent = [];
  router.refresh.mockClear();
  router.push.mockClear();
  sync.state = {
    initialized: true,
    status: "saved",
    pendingCount: 0,
    reauthRequired: false,
    reachable: true,
  };
  stubNetwork();
});

describe("ResetPlanControl", () => {
  it("stays closed while this device still has queued changes", () => {
    sync.state = { ...sync.state, status: "failed", pendingCount: 1 };
    renderControl();
    expect((screen.getByTestId("reset-plan-begin") as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByTestId("reset-plan-gate").textContent).toContain(
      "Wait until this phone",
    );
  });

  it("states what resetting a trained plan costs and records no start day of its own", async () => {
    stubNetwork({
      "/preview": () =>
        json({
          preview: { ...RESET_PREVIEW, loggedWorkouts: 2, startsOn: "2026-09-07" },
        }),
    });
    const user = userEvent.setup();
    renderControl();

    await user.click(screen.getByTestId("reset-plan-begin"));
    const confirm = await screen.findByTestId("reset-plan-confirm");
    expect(confirm.textContent).toContain(
      "Your 2 logged workouts stay in history; your current plan won't get a review.",
    );
    expect(screen.getByTestId("reset-starts").textContent).toMatch(/^Starts /);

    await user.click(screen.getByTestId("reset-plan-draft"));
    await screen.findByTestId("reset-plan-approve");
    // This flow replaces the plan today: the intent names no other day.
    expect(sent[1]!.body).not.toHaveProperty("startsOn");
  });

  it("previews without recording, drafts against the recorded intent, then approves it", async () => {
    const user = userEvent.setup();
    renderControl();

    await user.click(screen.getByTestId("reset-plan-begin"));
    const confirm = await screen.findByTestId("reset-plan-confirm");
    expect(confirm.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(confirm.textContent).toContain("Sep 7 – Sep 20");
    expect(sent.map((call) => call.url)).toEqual([
      `/api/cycles/${CYCLE_ID}/changes/preview`,
    ]);

    await user.click(screen.getByTestId("reset-plan-draft"));
    await screen.findByTestId("reset-plan-approve");
    expect(screen.getByTestId("reset-plan-summary").textContent).toBe(
      "Three full-body days a week.",
    );
    expect(screen.getByTestId("reset-plan-warnings").textContent).toContain(
      "No carries",
    );
    expect(screen.getByTestId("reset-plan-review").getAttribute("href")).toBe(
      `/plan/${REPLACEMENT_ID}`,
    );
    const recorded = sent[1]!;
    expect(recorded.url).toBe(`/api/cycles/${CYCLE_ID}/changes`);
    expect(recorded.body).toMatchObject({
      schemaVersion: 1,
      cycleId: CYCLE_ID,
      kind: "reset",
      expectedRevision: 1,
      contextHash: HASH,
    });
    expect(sent[2]!.body).toEqual({
      requestId: recorded.body.requestId,
      regenerate: false,
    });

    await user.click(screen.getByTestId("reset-plan-approve-button"));
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(`/plan/${REPLACEMENT_ID}`),
    );
    expect(sent[3]!.body).toEqual({
      requestId: recorded.body.requestId,
      expectedRevision: 1,
      contextHash: HASH,
      acknowledgeAvailabilityException: false,
    });
  });

  it("keeps the current plan by cancelling the recorded request", async () => {
    const user = userEvent.setup();
    renderControl();

    await user.click(screen.getByTestId("reset-plan-begin"));
    await user.click(await screen.findByTestId("reset-plan-draft"));
    await screen.findByTestId("reset-plan-approve");
    await user.click(screen.getByTestId("reset-plan-keep"));

    await screen.findByTestId("reset-plan-begin");
    expect(sent.at(-1)!.url).toBe(`/api/cycles/${CYCLE_ID}/changes/cancel`);
    expect(sent.at(-1)!.body).toEqual({ requestId: sent[1]!.body.requestId });
    expect(router.push).not.toHaveBeenCalled();
  });

  it("offers to plan again only when a model is available", async () => {
    const user = userEvent.setup();
    renderControl(true);
    await user.click(screen.getByTestId("reset-plan-begin"));
    await user.click(await screen.findByTestId("reset-plan-draft"));
    await user.click(await screen.findByTestId("reset-plan-redraft"));
    await waitFor(() =>
      expect(sent.at(-1)!.body).toEqual({
        requestId: sent[1]!.body.requestId,
        regenerate: true,
      }),
    );
  });

  it("shows a refusal and leaves the user on the step that failed", async () => {
    const user = userEvent.setup();
    stubNetwork({
      "/replacement": () =>
        json(
          {
            error: {
              code: "conflict",
              message: "This plan has a logged workout, so it cannot be reset.",
              details: { reason: "started_workout" },
            },
          },
          409,
        ),
    });
    renderControl();

    await user.click(screen.getByTestId("reset-plan-begin"));
    await user.click(await screen.findByTestId("reset-plan-draft"));

    await waitFor(() =>
      expect(screen.getByTestId("reset-plan-error").textContent).toContain(
        "logged workout",
      ),
    );
    expect(screen.getByTestId("reset-plan-confirm")).not.toBeNull();
    expect(router.push).not.toHaveBeenCalled();
  });
});
