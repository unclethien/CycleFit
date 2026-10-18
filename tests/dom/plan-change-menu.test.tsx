import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  PlanChangeMenu,
  type PlanChangeMenuProps,
} from "@/features/cycles/plan-change-menu";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";

/**
 * The live plan's one "Change plan" menu. Its items are the plan changes the
 * page can offer; each opens its flow in a sheet, one at a time; and an open
 * flow follows the page when it refreshes onto a new revision.
 */

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const sync = vi.hoisted(() => ({
  db: null,
  queueOwnerId: "menu-owner" as string | null,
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

const CYCLE_ID = "01936b3c-0000-7000-8000-0000000000e1";

let sent: { url: string; method: string; body: unknown }[] = [];

function props(overrides: Partial<PlanChangeMenuProps> = {}): PlanChangeMenuProps {
  return {
    cycleId: CYCLE_ID,
    swap: {
      revision: 3,
      startsOn: "2026-10-12",
      days: [
        {
          date: "2026-10-15",
          dayOffset: 3,
          name: "Push",
          isRest: false,
          trained: false,
          inPast: false,
        },
        {
          date: "2026-10-16",
          dayOffset: 4,
          name: "Pull",
          isRest: false,
          trained: false,
          inPast: false,
        },
      ],
    },
    catchUp: null,
    rewrite: { revision: 3, today: "2026-10-15", unitSystem: "imperial" },
    reset: { revision: 3, aiEnabled: false },
    canEnd: true,
    canDelete: true,
    ...overrides,
  };
}

function renderMenu(initial: PlanChangeMenuProps = props()) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const tree = (value: PlanChangeMenuProps) => (
    <QueryClientProvider client={queryClient}>
      <PlanChangeMenu {...value} />
      <Sheets />
    </QueryClientProvider>
  );
  const view = render(tree(initial));
  return {
    rerender: (next: PlanChangeMenuProps) => view.rerender(tree(next)),
    unmount: view.unmount,
  };
}

async function openMenu(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByTestId("plan-change-menu"));
}

beforeEach(() => {
  sent = [];
  router.push.mockClear();
  sync.state = {
    initialized: true,
    status: "saved",
    pendingCount: 0,
    reauthRequired: false,
    reachable: true,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      sent.push({
        url,
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return Promise.resolve(
        new Response(JSON.stringify({ cycleId: CYCLE_ID, status: "archived" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetUi();
});

describe("PlanChangeMenu", () => {
  it("is one ⋯ named for changing the plan, with no flow on the page", () => {
    renderMenu();
    const trigger = screen.getByTestId("plan-change-menu");
    expect(trigger.getAttribute("aria-label")).toContain("Change plan");
    for (const flow of ["swap-days", "rewrite-remaining", "reset-plan", "plan-exit"])
      expect(screen.queryByTestId(flow)).toBeNull();
  });

  it("lists every change the plan offers, in the order a lifter reaches for them", async () => {
    const user = userEvent.setup();
    renderMenu();
    await openMenu(user);

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading").textContent).toBe("Change plan");
    expect(
      within(dialog)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([
      "Swap two days",
      "Rewrite days ahead",
      "Reset plan",
      "End plan",
      "Delete plan",
    ]);
  });

  it("offers to catch up a missed day only when the page found one", async () => {
    const user = userEvent.setup();
    renderMenu(
      props({
        catchUp: { revision: 3, missed: [{ date: "2026-10-14", name: "Pull" }] },
      }),
    );
    await openMenu(user);

    expect(
      within(screen.getByRole("dialog"))
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([
      "Swap two days",
      "Catch up a missed day",
      "Rewrite days ahead",
      "Reset plan",
      "End plan",
      "Delete plan",
    ]);

    await user.click(screen.getByTestId("plan-change-catch-up"));
    const sheet = screen.getByRole("dialog");
    expect(sheet.getAttribute("aria-label")).toBe("Catch up a missed day");
    expect(within(sheet).getByTestId("catch-up")).toBeDefined();
  });

  it("leaves out the changes the plan cannot offer", async () => {
    const user = userEvent.setup();
    renderMenu(props({ swap: null, rewrite: null, canDelete: false }));
    await openMenu(user);

    expect(screen.queryByTestId("plan-change-swap")).toBeNull();
    expect(screen.queryByTestId("plan-change-rewrite")).toBeNull();
    expect(screen.queryByTestId("plan-delete-begin")).toBeNull();
    expect(screen.getByTestId("plan-change-reset")).toBeDefined();
    expect(screen.getByTestId("plan-end-begin")).toBeDefined();
  });

  it("opens the picked change in a sheet of its own, one at a time", async () => {
    const user = userEvent.setup();
    renderMenu();
    await openMenu(user);
    await user.click(screen.getByTestId("plan-change-swap"));

    const dialogs = screen.getAllByRole("dialog");
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]?.getAttribute("aria-label")).toBe("Swap two days");
    expect(within(dialogs[0]!).getByTestId("swap-days")).toBeDefined();
    expect(screen.queryByTestId("reset-plan")).toBeNull();
    expect(screen.queryByTestId("rewrite-remaining")).toBeNull();
    expect(sent).toEqual([]);
  });

  it("opens End straight on its question, and keeping the plan closes it", async () => {
    const user = userEvent.setup();
    renderMenu();
    await openMenu(user);
    await user.click(screen.getByTestId("plan-end-begin"));

    expect(screen.getByTestId("plan-end-confirm").textContent).toContain(
      "won't get a review",
    );
    expect(screen.queryByTestId("plan-delete-confirm")).toBeNull();

    await user.click(screen.getByTestId("plan-exit-keep"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent).toEqual([]);
  });

  it("deletes an untrained plan from its confirm and returns to the plan list", async () => {
    const user = userEvent.setup();
    renderMenu();
    await openMenu(user);
    await user.click(screen.getByTestId("plan-delete-begin"));
    await user.click(screen.getByTestId("plan-delete-confirmed"));

    expect(sent.map(({ url, method }) => ({ url, method }))).toEqual([
      { url: `/api/cycles/${CYCLE_ID}`, method: "DELETE" },
    ]);
    expect(router.push).toHaveBeenCalledWith("/plan");
  });

  it("asks an open flow's next step against the revision the page refreshed onto", async () => {
    const user = userEvent.setup();
    const view = renderMenu();
    await openMenu(user);
    await user.click(screen.getByTestId("plan-change-reset"));

    view.rerender(props({ reset: { revision: 4, aiEnabled: false } }));
    await user.click(screen.getByTestId("reset-plan-begin"));

    expect(sent[0]?.url).toContain(`/api/cycles/${CYCLE_ID}/`);
    expect((sent[0]?.body as { expectedRevision: number }).expectedRevision).toBe(4);
  });

  it("closes an open flow the refreshed plan no longer offers", async () => {
    const user = userEvent.setup();
    const view = renderMenu();
    await openMenu(user);
    await user.click(screen.getByTestId("plan-change-rewrite"));
    expect(screen.getByTestId("rewrite-remaining")).toBeDefined();

    view.rerender(props({ rewrite: null }));
    expect(screen.queryByTestId("rewrite-remaining")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes an open flow when the plan's page goes away", async () => {
    const user = userEvent.setup();
    const view = renderMenu();
    await openMenu(user);
    await user.click(screen.getByTestId("plan-change-swap"));
    expect(screen.getByTestId("swap-days")).toBeDefined();

    view.unmount();
    render(<Sheets />);
    expect(screen.queryByTestId("swap-days")).toBeNull();
  });

  it("puts focus on the safe answer when End or Delete opens on its question", async () => {
    const user = userEvent.setup();
    renderMenu();
    await openMenu(user);
    await user.click(screen.getByTestId("plan-delete-begin"));

    await screen.findByTestId("plan-delete-confirmed");
    expect(document.activeElement).toBe(screen.getByTestId("plan-exit-keep"));
  });

  it("hands focus back to the ⋯ when a flow's sheet closes", async () => {
    const user = userEvent.setup();
    renderMenu();
    await openMenu(user);
    await user.click(screen.getByTestId("plan-change-swap"));
    expect(screen.getByTestId("swap-days")).toBeDefined();

    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("swap-days")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("plan-change-menu"));
  });

  it("holds a flow's sheet open while its request is out", async () => {
    let settle: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (settle = resolve))),
    );
    const user = userEvent.setup();
    renderMenu();
    await openMenu(user);
    await user.click(screen.getByTestId("plan-end-begin"));
    await user.click(await screen.findByTestId("plan-end-confirmed"));
    await vi.waitFor(() => expect(settle).not.toBe(undefined));

    // Mid-request, Escape is refused: the answer has to land somewhere.
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("plan-exit")).toBeDefined();

    settle(
      new Response(JSON.stringify({ error: { message: "Try again later." } }), {
        status: 500,
        headers: { "content-type": "application/json" },
      }),
    );
    await screen.findByTestId("plan-exit-error");

    // Settled, the sheet lets go again.
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("plan-exit")).toBeNull();
  });
});
