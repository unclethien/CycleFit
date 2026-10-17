import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ResetPlanControl } from "@/features/cycles/reset-plan-control";
import type { PollPace } from "@/lib/cycles/await-written-cycle";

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
const NEW_REPLACEMENT_ID = "01936b3c-0000-7000-8000-0000000000c4";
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

let sent: { url: string; method: string; body: Record<string, unknown> }[] = [];
let responses: Record<string, () => Response | Promise<Response>>;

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
      sent.push({ url, method: init?.method ?? "GET", body });
      const path = url
        .replace(`/api/cycles/${CYCLE_ID}/changes`, "")
        .replace(/\?.*$/, "");
      return Promise.resolve(responses[path]!());
    }),
  );
}

function renderControl(aiEnabled = false, pace?: PollPace) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ResetPlanControl
        cycleId={CYCLE_ID}
        revision={1}
        aiEnabled={aiEnabled}
        {...(pace ? { pace } : {})}
      />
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
      // The approval names the draft on screen, so no other can be activated.
      replacementCycleId: REPLACEMENT_ID,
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

  it("shows the drafting bar while the planner works and the buttons stay disabled", async () => {
    let finish: (response: Response) => void = () => {};
    stubNetwork({
      "/replacement": () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    });
    const user = userEvent.setup();
    renderControl();

    await user.click(screen.getByTestId("reset-plan-begin"));
    await user.click(await screen.findByTestId("reset-plan-draft"));

    const bar = await screen.findByTestId("drafting-progress-bar");
    expect(bar.getAttribute("role")).toBe("progressbar");
    expect(screen.getByTestId("drafting-progress-bar").getAttribute("aria-busy")).toBe(
      "true",
    );
    expect(screen.getByTestId("reset-plan-draft").matches(":disabled")).toBe(true);
    expect(screen.getByTestId("reset-plan-keep").matches(":disabled")).toBe(true);

    finish(
      json({
        replacement: { ok: true, cycleId: REPLACEMENT_ID, existing: false },
      }),
    );
    await screen.findByTestId("reset-plan-approve");
    // It completes rather than vanishing mid-fill.
    expect(screen.getByTestId("drafting-progress").getAttribute("data-phase")).toBe(
      "finished",
    );
  });

  it("takes the bar away when planning fails", async () => {
    stubNetwork({
      "/replacement": () =>
        json({ error: { code: "conflict", message: "Not now." } }, 409),
    });
    const user = userEvent.setup();
    renderControl();

    await user.click(screen.getByTestId("reset-plan-begin"));
    await user.click(await screen.findByTestId("reset-plan-draft"));

    await screen.findByText("Not now.");
    expect(screen.queryByTestId("drafting-progress")).toBeNull();
  });

  it("keeps waiting through a cut request and shows the draft, without asking again", async () => {
    let release: (response: Response) => void = () => {};
    let reads = 0;
    stubNetwork({
      "/replacement": () => {
        if (sent.at(-1)!.method === "POST") return json({}, 524);
        reads += 1;
        if (reads === 1) return json({ replacement: null });
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      },
    });
    const user = userEvent.setup();
    renderControl(false, { attempts: 5, intervalMs: 1 });

    await user.click(screen.getByTestId("reset-plan-begin"));
    await user.click(await screen.findByTestId("reset-plan-draft"));

    // Between the cut and the draft the bar is still up and nothing can be tapped.
    await waitFor(() => expect(reads).toBe(2));
    expect(screen.getByTestId("drafting-progress-bar")).not.toBeNull();
    expect(screen.queryByTestId("reset-plan-error")?.textContent ?? "").toBe("");
    expect(screen.getByTestId("reset-plan-draft").matches(":disabled")).toBe(true);

    release(
      json({
        replacement: {
          ok: true,
          cycleId: REPLACEMENT_ID,
          existing: false,
          source: "ai",
          summary: "Drafted while the request was cut.",
          warnings: [],
        },
      }),
    );
    await screen.findByTestId("reset-plan-approve");
    expect(screen.getByTestId("reset-plan-summary").textContent).toBe(
      "Drafted while the request was cut.",
    );

    const toReplacement = sent.filter((call) =>
      call.url.includes("/changes/replacement"),
    );
    expect(toReplacement.map((call) => call.method)).toEqual(["POST", "GET", "GET"]);
    expect(toReplacement[1]!.url).toBe(
      `/api/cycles/${CYCLE_ID}/changes/replacement?requestId=${String(sent[1]!.body.requestId)}`,
    );
  });

  it("reports the failed request when the draft never turns up", async () => {
    stubNetwork({
      "/replacement": () =>
        sent.at(-1)!.method === "POST" ? json({}, 524) : json({ replacement: null }),
    });
    const user = userEvent.setup();
    renderControl(false, { attempts: 3, intervalMs: 1 });

    await user.click(screen.getByTestId("reset-plan-begin"));
    await user.click(await screen.findByTestId("reset-plan-draft"));

    await waitFor(() =>
      expect(screen.getByTestId("reset-plan-error").textContent).not.toBe(""),
    );
    expect(screen.getByTestId("reset-plan-confirm")).not.toBeNull();
    expect(sent.filter((call) => call.method === "GET")).toHaveLength(3);
    expect(screen.queryByTestId("drafting-progress")).toBeNull();
  });

  it("takes the old draft away on plan again and, through a cut request, waits for a different one", async () => {
    let posts = 0;
    let reads = 0;
    let release: (response: Response) => void = () => {};
    stubNetwork({
      "/replacement": () => {
        if (sent.at(-1)!.method === "POST") {
          posts += 1;
          return posts === 1
            ? json({
                replacement: {
                  ok: true,
                  cycleId: REPLACEMENT_ID,
                  existing: false,
                  summary: "The first draft.",
                },
              })
            : json({}, 524);
        }
        reads += 1;
        // The server keeps the old draft bound until the new one lands.
        if (reads === 1)
          return json({
            replacement: {
              ok: true,
              cycleId: REPLACEMENT_ID,
              existing: true,
              summary: "The first draft.",
            },
          });
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      },
    });
    const user = userEvent.setup();
    renderControl(true, { attempts: 5, intervalMs: 1 });

    await user.click(screen.getByTestId("reset-plan-begin"));
    await user.click(await screen.findByTestId("reset-plan-draft"));
    await user.click(await screen.findByTestId("reset-plan-redraft"));

    // The old draft and its Approve are gone while the new one is planned, and
    // the old one read back is not taken for the answer.
    await waitFor(() => expect(reads).toBe(2));
    expect(screen.queryByTestId("reset-plan-approve")).toBeNull();
    expect(screen.getByTestId("drafting-progress-bar")).not.toBeNull();
    expect(screen.queryByTestId("reset-plan-error")?.textContent ?? "").toBe("");

    release(
      json({
        replacement: {
          ok: true,
          cycleId: NEW_REPLACEMENT_ID,
          existing: false,
          summary: "The second draft.",
        },
      }),
    );
    await screen.findByTestId("reset-plan-approve");
    expect(screen.getByTestId("reset-plan-summary").textContent).toBe(
      "The second draft.",
    );
    expect(screen.getByTestId("reset-plan-review").getAttribute("href")).toBe(
      `/plan/${NEW_REPLACEMENT_ID}`,
    );
    // Planned once more, not twice, and the server is told only what it reads.
    expect(posts).toBe(2);
    const replans = sent.filter(
      (call) => call.method === "POST" && call.url.endsWith("/changes/replacement"),
    );
    expect(replans[1]!.body).toEqual({
      requestId: sent[1]!.body.requestId,
      regenerate: true,
    });
  });

  it("leaves no draft to approve when a cut plan-again never lands", async () => {
    let posts = 0;
    stubNetwork({
      "/replacement": () => {
        if (sent.at(-1)!.method === "GET")
          return json({
            replacement: { ok: true, cycleId: REPLACEMENT_ID, existing: true },
          });
        posts += 1;
        return posts === 1
          ? json({
              replacement: { ok: true, cycleId: REPLACEMENT_ID, existing: false },
            })
          : json({}, 524);
      },
    });
    const user = userEvent.setup();
    renderControl(true, { attempts: 3, intervalMs: 1 });

    await user.click(screen.getByTestId("reset-plan-begin"));
    await user.click(await screen.findByTestId("reset-plan-draft"));
    await user.click(await screen.findByTestId("reset-plan-redraft"));

    await waitFor(() =>
      expect(screen.getByTestId("reset-plan-error").textContent).not.toBe(""),
    );
    expect(sent.filter((call) => call.method === "GET")).toHaveLength(3);
    expect(screen.queryByTestId("reset-plan-approve")).toBeNull();
    expect(screen.getByTestId("reset-plan-confirm")).not.toBeNull();
  });

  it("shows the replacement the server holds when approval is refused for a different one", async () => {
    stubNetwork({
      "/apply": () =>
        json(
          {
            error: {
              code: "conflict",
              message:
                "The replacement changed since you reviewed it. Review the new one before approving.",
              details: { reason: "replacement_changed" },
            },
          },
          409,
        ),
      "/replacement": () =>
        sent.at(-1)!.method === "POST"
          ? json({
              replacement: {
                ok: true,
                cycleId: REPLACEMENT_ID,
                existing: false,
                summary: "The first draft.",
              },
            })
          : json({
              replacement: {
                ok: true,
                cycleId: NEW_REPLACEMENT_ID,
                existing: false,
                summary: "The second draft.",
              },
            }),
    });
    const user = userEvent.setup();
    renderControl(true);

    await user.click(screen.getByTestId("reset-plan-begin"));
    await user.click(await screen.findByTestId("reset-plan-draft"));
    await user.click(await screen.findByTestId("reset-plan-approve-button"));

    await waitFor(() =>
      expect(screen.getByTestId("reset-plan-summary").textContent).toBe(
        "The second draft.",
      ),
    );
    expect(screen.getByTestId("reset-plan-error").textContent).toContain(
      "Review the new one",
    );
    expect(router.push).not.toHaveBeenCalled();
  });

  it("keeps the draft on screen when approval is refused for another reason", async () => {
    const draft = {
      replacement: {
        ok: true,
        cycleId: REPLACEMENT_ID,
        existing: false,
        summary: "The first draft.",
      },
    };
    stubNetwork({
      "/apply": () =>
        json(
          {
            error: {
              code: "conflict",
              message:
                "Your plan or preferences changed since you reviewed it. Preview again.",
              details: { reason: "context_changed" },
            },
          },
          409,
        ),
      "/replacement": () => json(draft),
    });
    const user = userEvent.setup();
    renderControl(true);

    await user.click(screen.getByTestId("reset-plan-begin"));
    await user.click(await screen.findByTestId("reset-plan-draft"));
    await user.click(await screen.findByTestId("reset-plan-approve-button"));

    await waitFor(() =>
      expect(screen.getByTestId("reset-plan-error").textContent).toContain(
        "Preview again",
      ),
    );
    expect(screen.getByTestId("reset-plan-summary").textContent).toBe(
      "The first draft.",
    );
    expect(router.push).not.toHaveBeenCalled();
  });

  it("stops reading for the draft when the control leaves the screen, and says nothing", async () => {
    stubNetwork({
      "/replacement": () =>
        sent.at(-1)!.method === "POST" ? json({}, 524) : json({ replacement: null }),
    });
    const user = userEvent.setup();
    const { unmount } = renderControl(false, { attempts: 50, intervalMs: 5 });

    await user.click(screen.getByTestId("reset-plan-begin"));
    await user.click(await screen.findByTestId("reset-plan-draft"));
    await waitFor(() =>
      expect(sent.filter((call) => call.method === "GET").length).toBeGreaterThan(1),
    );

    unmount();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const reads = sent.filter((call) => call.method === "GET").length;
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(sent.filter((call) => call.method === "GET")).toHaveLength(reads);
    expect(reads).toBeLessThan(50);
    expect(document.body.textContent).not.toContain("Request failed");
  });
});
