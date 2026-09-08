import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CoachDock } from "@/features/coach/coach-dock";
import { CoachEntry } from "@/features/coach/coach-entry";
import {
  getCoachPanel,
  openCoach,
  resetCoachPanel,
  setCoachProposalPending,
} from "@/features/coach/coach-panel-store";

/**
 * The coach's floating bubble and panel.
 *
 * The whole reason it lives in the layout is that minimizing must not throw
 * away what the user typed, the reply on its way or a review waiting to be
 * approved — so the assertions below are about the panel staying mounted while
 * hidden, about the bubble saying a review is waiting, and about who is offered
 * a coach at all. A deployment with no model, a signed-out device and the two
 * routes that own their own bottom corner get nothing.
 */

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
const nav = vi.hoisted(() => ({ pathname: "/today" }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => nav.pathname,
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

/** The queue belongs to the layout; the dock only needs a state to read. */
const sync = vi.hoisted(() => ({
  db: null,
  queueOwnerId: "coach-owner" as string | null,
  state: {
    initialized: true,
    status: "saved",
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

const USER = "01936b3c-0000-7000-8000-00000000b001";

let requested: string[] = [];

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function stubNetwork({ aiEnabled }: { aiEnabled: boolean }) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      requested.push(url);
      if (url.startsWith("/api/onboarding/status"))
        return Promise.resolve(
          json({ onboarded: true, unitSystem: "metric", coachName: "Kai", aiEnabled }),
        );
      if (url === "/api/coach/threads") return Promise.resolve(json({ threads: [] }));
      throw new Error(`unexpected ${url}`);
    }),
  );
}

function renderDock({
  aiEnabled = true,
  signedIn = true,
  pathname = "/today",
  extra = null,
}: {
  aiEnabled?: boolean;
  signedIn?: boolean;
  pathname?: string;
  extra?: ReactNode;
} = {}) {
  nav.pathname = pathname;
  if (signedIn) document.cookie = `cyclefit_user=${USER}`;
  stubNetwork({ aiEnabled });

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const tree = (
    <QueryClientProvider client={queryClient}>
      {extra}
      <CoachDock />
    </QueryClientProvider>
  );
  const view = render(tree);

  return {
    user: userEvent.setup(),
    /** The layout re-rendering on a route change, which is all a nav is here. */
    navigate: (to: string) => {
      nav.pathname = to;
      view.rerender(tree);
    },
  };
}

const bubble = () => screen.getByTestId("coach-bubble");
const panel = () => screen.getByTestId("coach-panel");
const input = () => screen.getByTestId("coach-input") as HTMLTextAreaElement;

beforeEach(() => {
  requested = [];
  router.push.mockClear();
  resetCoachPanel();
});

afterEach(() => {
  document.cookie = "cyclefit_user=; max-age=0";
  vi.unstubAllGlobals();
});

describe("CoachDock", () => {
  it("offers nothing when this deployment has no model behind the coach", async () => {
    renderDock({ aiEnabled: false });

    // The read has to have answered before "nothing" means anything.
    await waitFor(() => {
      expect(requested).toContain("/api/onboarding/status");
    });
    expect(screen.queryByTestId("coach-bubble")).toBeNull();
    expect(screen.queryByTestId("coach-panel")).toBeNull();
  });

  it("offers nothing before sign-in, and asks nothing of the server", async () => {
    renderDock({ signedIn: false });

    await waitFor(() => {
      expect(screen.queryByTestId("coach-bubble")).toBeNull();
    });
    expect(requested).toEqual([]);
  });

  it.each(["/coach", "/workout", "/workout/live"])(
    "stays mounted but out of sight on %s",
    async (pathname) => {
      openCoach();
      renderDock({ pathname });

      await waitFor(() => {
        expect(requested).toContain("/api/onboarding/status");
      });
      // Hidden rather than gone: a proposal made before starting the workout is
      // still there when the user comes back for it.
      const bubble = await screen.findByTestId("coach-bubble");
      expect(bubble.hasAttribute("hidden")).toBe(true);
      expect(screen.getByTestId("coach-panel").hasAttribute("hidden")).toBe(true);
    },
  );

  it("opens on the bubble, named after the coach, with focus in the box", async () => {
    const { user } = renderDock();

    const opener = await screen.findByTestId("coach-bubble");
    expect(opener.getAttribute("aria-label")).toBe("Ask Kai");
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    // Mounted from the start, hidden until asked for.
    expect(panel().hasAttribute("hidden")).toBe(true);

    await user.click(opener);

    expect(panel().hasAttribute("hidden")).toBe(false);
    expect(panel().getAttribute("aria-label")).toBe("Kai");
    expect(panel().getAttribute("aria-modal")).toBe("false");
    expect(opener.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(input());
  });

  it("keeps the draft through a minimize, and hands focus back to the bubble", async () => {
    const { user } = renderDock();

    await user.click(await screen.findByTestId("coach-bubble"));
    await user.type(input(), "Can I go up next time?");

    await user.click(screen.getByTestId("coach-panel-minimize"));

    // Hidden, not unmounted: the draft is React state in the conversation.
    expect(panel().hasAttribute("hidden")).toBe(true);
    expect(screen.queryByTestId("coach-panel")).not.toBeNull();
    expect(document.activeElement).toBe(bubble());

    await user.click(bubble());

    expect(panel().hasAttribute("hidden")).toBe(false);
    expect(input().value).toBe("Can I go up next time?");
  });

  it("carries the conversation from one screen to the next", async () => {
    const { user, navigate } = renderDock({ pathname: "/plan/cyc-1" });

    await user.click(await screen.findByTestId("coach-bubble"));
    await user.type(input(), "Can I go up next time?");
    await user.click(screen.getByTestId("coach-panel-minimize"));

    // The dock is mounted by the layout, which a route change does not
    // remount — so what was typed on the plan is still there on Today.
    act(() => navigate("/today"));

    await user.click(bubble());
    expect(input().value).toBe("Can I go up next time?");
  });

  it("says on the bubble that a change is waiting to be approved", async () => {
    const { user } = renderDock();

    await user.click(await screen.findByTestId("coach-bubble"));
    act(() => setCoachProposalPending(true));

    expect(bubble().getAttribute("aria-label")).toBe("Ask Kai, 1 change waiting");
    expect(bubble().className).toContain("waiting");

    act(() => setCoachProposalPending(false));
    expect(bubble().getAttribute("aria-label")).toBe("Ask Kai");
  });

  it("minimizes on Escape from inside the panel", async () => {
    const { user } = renderDock();

    await user.click(await screen.findByTestId("coach-bubble"));
    expect(panel().hasAttribute("hidden")).toBe(false);

    await user.keyboard("{Escape}");

    expect(panel().hasAttribute("hidden")).toBe(true);
    expect(document.activeElement).toBe(bubble());
  });

  it("opens over the screen the entry card is on, with that cycle as context", async () => {
    const { user } = renderDock({
      pathname: "/plan/cyc-1",
      extra: (
        <CoachEntry
          coachName="Kai"
          subtitle="Questions about this plan"
          testId="cycle-coach-entry"
          cycleId="cyc-1"
        />
      ),
    });

    await user.click(screen.getByTestId("cycle-coach-entry"));

    expect((await screen.findByTestId("coach-panel")).hasAttribute("hidden")).toBe(
      false,
    );
    // The plan the question is about is still on screen, at its own URL.
    expect(router.push).not.toHaveBeenCalled();
    expect(getCoachPanel().cycleId).toBe("cyc-1");
  });

  it("puts nothing into a server render, so the precached shells still hydrate", () => {
    document.cookie = `cyclefit_user=${USER}`;
    stubNetwork({ aiEnabled: true });
    const queryClient = new QueryClient();

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <CoachDock />
      </QueryClientProvider>,
    );

    // No cookie on the server, and none read during hydration either: the dock
    // fills in after it, which is why there is nothing to mismatch.
    expect(html).toBe("");
  });
});
