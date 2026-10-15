import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PlanExitControls } from "@/features/cycles/plan-exit-controls";

/**
 * "End plan" and "Delete plan" on a plan's page. Nothing is sent until the user
 * confirms, nothing is sent while this device still has queued changes, and a
 * refusal from the server is shown rather than swallowed.
 */

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const sync = vi.hoisted(() => ({
  db: null,
  queueOwnerId: "exit-owner" as string | null,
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

const CYCLE_ID = "01936b3c-0000-7000-8000-0000000000d1";

let sent: { url: string; method: string }[] = [];
let answer: () => Response;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderControls(props: {
  canEnd: boolean;
  canDelete: boolean;
  exit?: "end" | "delete";
  onClose?: () => void;
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <PlanExitControls cycleId={CYCLE_ID} {...props} />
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
  answer = () => json({ cycleId: CYCLE_ID, status: "archived" });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      sent.push({ url, method: init?.method ?? "GET" });
      return Promise.resolve(answer());
    }),
  );
});

describe("PlanExitControls", () => {
  it("offers End on a trained active plan, and Delete only when nothing was logged", () => {
    renderControls({ canEnd: true, canDelete: false });
    expect(screen.getByTestId("plan-end-begin")).toBeDefined();
    expect(screen.queryByTestId("plan-delete-begin")).toBeNull();
  });

  it("renders nothing for a plan that can be neither ended nor deleted", () => {
    renderControls({ canEnd: false, canDelete: false });
    expect(screen.queryByTestId("plan-exit")).toBeNull();
  });

  it("stays closed while this device still has queued changes", () => {
    sync.state = { ...sync.state, status: "failed", pendingCount: 1 };
    renderControls({ canEnd: true, canDelete: true });
    expect((screen.getByTestId("plan-end-begin") as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(
      (screen.getByTestId("plan-delete-begin") as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByTestId("plan-exit-gate").textContent).toContain(
      "Wait until this phone",
    );
  });

  it("asks before ending, then ends the plan and returns to the plan list", async () => {
    const user = userEvent.setup();
    renderControls({ canEnd: true, canDelete: false });

    await user.click(screen.getByTestId("plan-end-begin"));
    expect(screen.getByTestId("plan-end-confirm").textContent).toContain(
      "won't get a review",
    );
    expect(sent).toEqual([]);

    await user.click(screen.getByTestId("plan-end-confirmed"));
    expect(sent).toEqual([{ url: `/api/cycles/${CYCLE_ID}/end`, method: "POST" }]);
    expect(router.push).toHaveBeenCalledWith("/plan");
  });

  it("keeps the plan when the user backs out", async () => {
    const user = userEvent.setup();
    renderControls({ canEnd: true, canDelete: true });

    await user.click(screen.getByTestId("plan-delete-begin"));
    await user.click(screen.getByTestId("plan-exit-keep"));
    expect(screen.getByTestId("plan-delete-begin")).toBeDefined();
    expect(sent).toEqual([]);
  });

  it("deletes an untrained plan after confirmation", async () => {
    answer = () => json({ cycleId: CYCLE_ID });
    const user = userEvent.setup();
    renderControls({ canEnd: false, canDelete: true });

    await user.click(screen.getByTestId("plan-delete-begin"));
    await user.click(screen.getByTestId("plan-delete-confirmed"));
    expect(sent).toEqual([{ url: `/api/cycles/${CYCLE_ID}`, method: "DELETE" }]);
    expect(router.push).toHaveBeenCalledWith("/plan");
  });

  it("shows the server's reason when it refuses", async () => {
    answer = () =>
      json(
        {
          error: {
            code: "conflict",
            message:
              "Finish or abandon the workout in progress before ending this plan.",
            details: { reason: "workout_in_progress" },
          },
        },
        409,
      );
    const user = userEvent.setup();
    renderControls({ canEnd: true, canDelete: false });

    await user.click(screen.getByTestId("plan-end-begin"));
    await user.click(screen.getByTestId("plan-end-confirmed"));
    expect((await screen.findByTestId("plan-exit-error")).textContent).toContain(
      "workout in progress",
    );
    expect(router.push).not.toHaveBeenCalled();
  });

  it("re-checks the queue at the confirm and sends nothing if it filled up", async () => {
    const user = userEvent.setup();
    renderControls({ canEnd: true, canDelete: false });

    await user.click(screen.getByTestId("plan-end-begin"));
    sync.engine.refreshState.mockResolvedValueOnce({
      ...sync.state,
      pendingCount: 2,
    });
    await user.click(screen.getByTestId("plan-end-confirmed"));
    expect((await screen.findByTestId("plan-exit-error")).textContent).toContain(
      "Wait until this phone",
    );
    expect(sent).toEqual([]);
  });

  describe("opened from the plan's menu on one exit", () => {
    it("starts on that exit's question, with the other exit nowhere", () => {
      renderControls({ canEnd: true, canDelete: true, exit: "delete" });
      expect(screen.getByTestId("plan-exit").querySelector("h2")?.textContent).toBe(
        "Delete plan",
      );
      expect(screen.getByTestId("plan-delete-confirm").textContent).toContain(
        "can't be undone",
      );
      expect(screen.queryByTestId("plan-end-begin")).toBeNull();
      expect(screen.queryByTestId("plan-delete-begin")).toBeNull();
      expect(sent).toEqual([]);
    });

    it("hands back to the menu's sheet when the user keeps the plan", async () => {
      const onClose = vi.fn();
      const user = userEvent.setup();
      renderControls({ canEnd: true, canDelete: false, exit: "end", onClose });

      await user.click(screen.getByTestId("plan-exit-keep"));
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(sent).toEqual([]);
    });

    it("ends the plan from its question and returns to the plan list", async () => {
      const user = userEvent.setup();
      renderControls({ canEnd: true, canDelete: false, exit: "end" });

      await user.click(screen.getByTestId("plan-end-confirmed"));
      expect(sent).toEqual([{ url: `/api/cycles/${CYCLE_ID}/end`, method: "POST" }]);
      expect(router.push).toHaveBeenCalledWith("/plan");
    });

    it("holds the confirm while this device still has queued changes", () => {
      sync.state = { ...sync.state, status: "failed", pendingCount: 1 };
      renderControls({ canEnd: true, canDelete: false, exit: "end" });
      expect(
        (screen.getByTestId("plan-end-confirmed") as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(screen.getByTestId("plan-exit-gate").textContent).toContain(
        "Wait until this phone",
      );
    });

    it("renders nothing for an exit the plan cannot take", () => {
      renderControls({ canEnd: true, canDelete: false, exit: "delete" });
      expect(screen.queryByTestId("plan-exit")).toBeNull();
    });
  });
});
