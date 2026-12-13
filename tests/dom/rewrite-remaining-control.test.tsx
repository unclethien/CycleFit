import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { RewriteRemainingControl } from "@/features/cycles/rewrite-remaining-control";

/**
 * "Rewrite what's ahead" on an active cycle's page. The live plan is not
 * touched by anything on this screen except the final approval, so the tests
 * follow the requests: only a preview before the user commits, the intent
 * recorded with today's date and the rewrite drafted against it, approval
 * naming that request, and keeping the plan withdrawing a recorded one.
 */

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const sync = vi.hoisted(() => ({
  db: null,
  queueOwnerId: "rewrite-owner" as string | null,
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

const CYCLE_ID = "01936b3c-0000-7000-8000-0000000000d2";
const DRAFT_ID = "01936b3c-0000-7000-8000-0000000000d3";
const REMOVED_ID = "01936b3c-0000-7000-8000-0000000000d4";
const KEPT_ID = "01936b3c-0000-7000-8000-0000000000d5";
const HASH = "c".repeat(64);
const TODAY = "2026-09-14";

const PREVIEW = {
  cycleId: CYCLE_ID,
  expectedRevision: 2,
  contextHash: HASH,
  today: TODAY,
  previewOnly: true,
  kind: "rewrite",
  dates: [
    { dayOffset: 7, date: TODAY, name: "Upper A", isRest: false },
    { dayOffset: 9, date: "2026-09-16", name: "Lower A", isRest: false },
  ],
  includesToday: true,
  budgetMinutes: 45,
};

const DIFF = {
  schemaVersion: 1,
  summary: { added: 0, removed: 1, changed: 0, kept: 1, moved: 0 },
  days: [
    {
      dayOffset: 7,
      kind: "changed",
      changes: [
        {
          kind: "removed",
          exerciseId: REMOVED_ID,
          name: "Cable fly",
          before: {
            sets: 3,
            repMin: 10,
            repMax: 12,
            targetDurationSeconds: null,
            targetLoadKg: null,
            targetRir: null,
            targetRpe: null,
            progressionStrategy: "double_progression",
          },
        },
        {
          kind: "kept",
          exerciseId: KEPT_ID,
          name: "Bench press",
          allowedActionKind: null,
          explanation: "",
        },
      ],
    },
  ],
};

const REWRITE = {
  ok: true,
  draftId: DRAFT_ID,
  source: "trim",
  summary: "Ends 2 workouts sooner so each fits your 45 minutes.",
  warnings: ["Lower B is outside this rewrite and unchanged: it runs long."],
  fallbackReason: null,
  diff: DIFF,
  changedExercises: [
    { dayOffset: 7, exerciseId: REMOVED_ID, name: "Cable fly", change: "removed" },
  ],
  dates: PREVIEW.dates,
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
    "/preview": () => json({ preview: PREVIEW }),
    "": () =>
      json({
        replayed: false,
        request: {
          requestId: sent.at(-1)!.body.requestId,
          kind: "rewrite",
          status: "pending",
        },
      }),
    "/rewrite": () => json({ rewrite: REWRITE }),
    "/apply": () =>
      json({
        replayed: false,
        result: {
          kind: "rewrite",
          cycleId: CYCLE_ID,
          appliedAt: "2026-09-14T15:00:00.000Z",
          revision: 3,
          today: TODAY,
          rewrittenOffsets: [7, 8, 9],
          source: "trim",
        },
      }),
    "/cancel": () => json({ ok: true, status: "cancelled" }),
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

function renderControl(pace = { attempts: 3, intervalMs: 1 }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RewriteRemainingControl
        cycleId={CYCLE_ID}
        revision={2}
        today={TODAY}
        pace={pace}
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

describe("RewriteRemainingControl", () => {
  it("stays closed while this device still has queued changes", () => {
    sync.state = { ...sync.state, status: "failed", pendingCount: 1 };
    renderControl();

    expect(
      (screen.getByTestId("rewrite-remaining-begin") as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByTestId("rewrite-remaining-gate").textContent).toContain(
      "Wait until this phone",
    );
  });

  it("previews today's date without recording anything, and warns about other devices", async () => {
    const user = userEvent.setup();
    renderControl();

    await user.click(screen.getByTestId("rewrite-remaining-begin"));
    const confirm = await screen.findByTestId("rewrite-remaining-confirm");

    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(`/api/cycles/${CYCLE_ID}/changes/preview`);
    expect(sent[0]!.body).toEqual({
      kind: "rewrite",
      expectedRevision: 2,
      requestedDate: TODAY,
    });
    expect(confirm.textContent).toContain("Rewrite 2 workouts");
    expect(confirm.textContent).toContain("45 minutes");
    expect(confirm.textContent).toContain("today's");
    const dates = screen.getByTestId("rewrite-remaining-dates").textContent ?? "";
    expect(dates).toContain("Upper A");
    expect(dates).toContain("Lower A");
    expect(screen.getByTestId("rewrite-remaining-warning").textContent).toContain(
      "Don't use this while another device has a workout that hasn't synced.",
    );
  });

  it("records the intent with today's date, shows what comes out, then approves that request below the comparison", async () => {
    const user = userEvent.setup();
    renderControl();

    await user.click(screen.getByTestId("rewrite-remaining-begin"));
    await user.click(await screen.findByTestId("rewrite-remaining-prepare"));
    await screen.findByTestId("rewrite-remaining-approve");

    const recorded = sent[1]!;
    expect(recorded.url).toBe(`/api/cycles/${CYCLE_ID}/changes`);
    expect(recorded.body).toMatchObject({
      schemaVersion: 1,
      cycleId: CYCLE_ID,
      kind: "rewrite",
      expectedRevision: 2,
      contextHash: HASH,
      requestedDate: TODAY,
    });
    expect(sent[2]!.url).toBe(`/api/cycles/${CYCLE_ID}/changes/rewrite`);
    expect(sent[2]!.body).toEqual({
      requestId: recorded.body.requestId,
      regenerate: false,
    });

    expect(screen.getByTestId("rewrite-remaining-summary").textContent).toBe(
      REWRITE.summary,
    );
    expect(screen.getByTestId("rewrite-remaining-changed").textContent).toContain(
      "Out: Cable fly",
    );
    // The diff panel carries its own heading and the draft's warnings, and
    // does not claim the reasons came from a model or an engine.
    const panel = screen.getByTestId("plan-diff");
    expect(panel.textContent).toContain("Changes to the days ahead");
    expect(panel.textContent).toContain("1 removed");
    expect(screen.getByTestId("plan-diff-warnings").textContent).toContain(
      "it runs long",
    );
    expect(panel.textContent).not.toContain("Each line carries");
    // The decision comes after the comparison, never above it.
    for (const action of [
      screen.getByTestId("rewrite-remaining-approve-button"),
      screen.getByTestId("rewrite-remaining-keep"),
    ])
      expect(
        panel.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();

    await user.click(screen.getByTestId("rewrite-remaining-approve-button"));
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
    expect(sent[3]!.url).toBe(`/api/cycles/${CYCLE_ID}/changes/apply`);
    expect(sent[3]!.body).toEqual({
      requestId: recorded.body.requestId,
      expectedRevision: 2,
      contextHash: HASH,
      acknowledgeAvailabilityException: false,
    });
    expect((await screen.findByTestId("rewrite-remaining-done")).textContent).toContain(
      "Rewrote 2 workouts",
    );
    expect(screen.queryByTestId("plan-diff")).toBeNull();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("keeps the plan by withdrawing the recorded request", async () => {
    const user = userEvent.setup();
    renderControl();

    await user.click(screen.getByTestId("rewrite-remaining-begin"));
    await user.click(await screen.findByTestId("rewrite-remaining-prepare"));
    await screen.findByTestId("rewrite-remaining-approve");
    await user.click(screen.getByTestId("rewrite-remaining-keep"));

    await screen.findByTestId("rewrite-remaining-begin");
    expect(sent.at(-1)!.url).toBe(`/api/cycles/${CYCLE_ID}/changes/cancel`);
    expect(sent.at(-1)!.body).toEqual({ requestId: sent[1]!.body.requestId });
    expect(screen.queryByTestId("plan-diff")).toBeNull();
  });

  it("keeps the plan from the preview without sending anything more", async () => {
    const user = userEvent.setup();
    renderControl();

    await user.click(screen.getByTestId("rewrite-remaining-begin"));
    await user.click(await screen.findByTestId("rewrite-remaining-keep"));

    await screen.findByTestId("rewrite-remaining-begin");
    expect(sent).toHaveLength(1);
  });

  it("shows a refusal and leaves the user on the step that failed", async () => {
    const user = userEvent.setup();
    stubNetwork({
      "/rewrite": () =>
        json(
          {
            error: {
              code: "conflict",
              message: "Every workout still ahead already fits your session length.",
              details: { reason: "nothing_to_trim" },
            },
          },
          409,
        ),
    });
    renderControl();

    await user.click(screen.getByTestId("rewrite-remaining-begin"));
    await user.click(await screen.findByTestId("rewrite-remaining-prepare"));

    await waitFor(() =>
      expect(screen.getByTestId("rewrite-remaining-error").textContent).toContain(
        "already fits",
      ),
    );
    expect(screen.getByTestId("rewrite-remaining-confirm")).not.toBeNull();
    expect(sent.map((call) => call.url)).not.toContain(
      `/api/cycles/${CYCLE_ID}/changes/apply`,
    );
  });

  it("does not apply a different kind of change than the one reviewed", async () => {
    const user = userEvent.setup();
    stubNetwork({
      "/apply": () =>
        json({
          replayed: false,
          result: {
            kind: "reset",
            archivedCycleId: CYCLE_ID,
            replacementCycleId: DRAFT_ID,
            appliedAt: "2026-09-14T15:00:00.000Z",
          },
        }),
    });
    renderControl();

    await user.click(screen.getByTestId("rewrite-remaining-begin"));
    await user.click(await screen.findByTestId("rewrite-remaining-prepare"));
    await user.click(await screen.findByTestId("rewrite-remaining-approve-button"));

    await waitFor(() =>
      expect(screen.getByTestId("rewrite-remaining-error").textContent).toContain(
        "different change",
      ),
    );
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("says the planner redraws the days and that some exercises may change, before anything is prepared", async () => {
    const user = userEvent.setup();
    renderControl();

    await user.click(screen.getByTestId("rewrite-remaining-begin"));
    const confirm = await screen.findByTestId("rewrite-remaining-confirm");

    expect(confirm.textContent).toContain("redraws each one");
    expect(confirm.textContent).toContain("Some exercises may change");
    expect(confirm.textContent).toContain("ended sooner instead");
  });

  it("shows the planner's rewrite without calling it the engine's, and says what a new exercise costs", async () => {
    const user = userEvent.setup();
    stubNetwork({
      "/rewrite": () =>
        json({
          rewrite: {
            ...REWRITE,
            source: "model",
            summary: "Plans 2 workouts again to fit your 45 minutes.",
            changedExercises: [
              ...REWRITE.changedExercises,
              { dayOffset: 7, exerciseId: KEPT_ID, name: "Pec deck", change: "added" },
            ],
          },
        }),
    });
    renderControl();

    await user.click(screen.getByTestId("rewrite-remaining-begin"));
    await user.click(await screen.findByTestId("rewrite-remaining-prepare"));
    await screen.findByTestId("rewrite-remaining-approve");

    const changed = screen.getByTestId("rewrite-remaining-changed").textContent ?? "";
    expect(changed).toContain("Out: Cable fly");
    expect(changed).toContain("In: Pec deck");
    expect(screen.getByTestId("rewrite-remaining-changed-note").textContent).toContain(
      "no last-time numbers",
    );
    expect(screen.queryByTestId("plan-diff-fallback")).toBeNull();
    expect(screen.getByTestId("plan-diff").textContent).not.toContain(
      "this is the engine's plan",
    );
  });

  it("tells the user why the trim was used when the planner could not be", async () => {
    const user = userEvent.setup();
    stubNetwork({
      "/rewrite": () =>
        json({ rewrite: { ...REWRITE, fallbackReason: "failed_gates" } }),
    });
    renderControl();

    await user.click(screen.getByTestId("rewrite-remaining-begin"));
    await user.click(await screen.findByTestId("rewrite-remaining-prepare"));
    await screen.findByTestId("rewrite-remaining-approve");

    expect(screen.getByTestId("plan-diff-fallback").textContent).toContain(
      "failed the safety checks",
    );
    expect(screen.queryByTestId("rewrite-remaining-changed-note")).toBeNull();
  });

  it("reads the draft back when the connection gives up on the long request, without asking again", async () => {
    const user = userEvent.setup();
    let reads = 0;
    stubNetwork({
      "/rewrite": () => {
        if (sent.at(-1)!.method === "POST") return json({}, 524);
        reads += 1;
        return json({ rewrite: reads < 3 ? null : REWRITE });
      },
    });
    renderControl();

    await user.click(screen.getByTestId("rewrite-remaining-begin"));
    await user.click(await screen.findByTestId("rewrite-remaining-prepare"));
    await screen.findByTestId("rewrite-remaining-approve");

    const toRewrite = sent.filter((call) => call.url.includes("/changes/rewrite"));
    expect(toRewrite.map((call) => call.method)).toEqual(["POST", "GET", "GET", "GET"]);
    expect(toRewrite[1]!.url).toBe(
      `/api/cycles/${CYCLE_ID}/changes/rewrite?requestId=${String(sent[1]!.body.requestId)}`,
    );
    expect(screen.queryByTestId("rewrite-remaining-error")?.textContent ?? "").toBe("");
  });

  it("reports the failed request when the draft never turns up", async () => {
    const user = userEvent.setup();
    stubNetwork({
      "/rewrite": () =>
        sent.at(-1)!.method === "POST" ? json({}, 524) : json({ rewrite: null }),
    });
    renderControl();

    await user.click(screen.getByTestId("rewrite-remaining-begin"));
    await user.click(await screen.findByTestId("rewrite-remaining-prepare"));

    await waitFor(() =>
      expect(screen.getByTestId("rewrite-remaining-error").textContent).not.toBe(""),
    );
    expect(screen.getByTestId("rewrite-remaining-confirm")).not.toBeNull();
    expect(sent.filter((call) => call.method === "GET")).toHaveLength(3);
  });

  it("shows the drafting bar while the planner works, keeps it up through a cut request, and completes with the draft", async () => {
    const user = userEvent.setup();
    let release: (response: Response) => void = () => {};
    let reads = 0;
    stubNetwork({
      "/rewrite": () => {
        if (sent.at(-1)!.method === "POST") return json({}, 524);
        reads += 1;
        if (reads === 1) return json({ rewrite: null });
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      },
    });
    renderControl({ attempts: 5, intervalMs: 1 });

    await user.click(screen.getByTestId("rewrite-remaining-begin"));
    expect(screen.queryByTestId("drafting-progress")).toBeNull();
    await user.click(await screen.findByTestId("rewrite-remaining-prepare"));

    await waitFor(() => expect(reads).toBe(2));
    expect(screen.getByTestId("drafting-progress-bar").getAttribute("role")).toBe(
      "progressbar",
    );
    expect(screen.getByTestId("rewrite-remaining-prepare").matches(":disabled")).toBe(
      true,
    );
    expect(screen.queryByTestId("rewrite-remaining-error")?.textContent ?? "").toBe("");

    release(json({ rewrite: REWRITE }));
    await screen.findByTestId("rewrite-remaining-approve");
    expect(screen.getByTestId("drafting-progress").getAttribute("data-phase")).toBe(
      "finished",
    );
  });

  it("takes the bar away when the rewrite cannot be prepared", async () => {
    const user = userEvent.setup();
    stubNetwork({
      "/rewrite": () =>
        json({ error: { code: "conflict", message: "Preview again." } }, 409),
    });
    renderControl();

    await user.click(screen.getByTestId("rewrite-remaining-begin"));
    await user.click(await screen.findByTestId("rewrite-remaining-prepare"));

    await screen.findByText("Preview again.");
    expect(screen.queryByTestId("drafting-progress")).toBeNull();
  });

  it("stops reading for the draft when the control leaves the screen, and says nothing", async () => {
    const user = userEvent.setup();
    stubNetwork({
      "/rewrite": () =>
        sent.at(-1)!.method === "POST" ? json({}, 524) : json({ rewrite: null }),
    });
    const { unmount } = renderControl({ attempts: 50, intervalMs: 5 });

    await user.click(screen.getByTestId("rewrite-remaining-begin"));
    await user.click(await screen.findByTestId("rewrite-remaining-prepare"));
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
