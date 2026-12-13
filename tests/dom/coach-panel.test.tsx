import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CoachEntry } from "@/features/coach/coach-entry";
import { CoachHost } from "@/features/coach/coach-host";
import {
  getCoachPanel,
  openCoach,
  resetCoachPanel,
  setCoachProposalPending,
} from "@/features/coach/coach-panel-store";
import { CoachScreen } from "@/features/coach/coach-screen";
import { openSheet, resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { coachKeys } from "@/lib/query/keys";
import {
  allowDocumentReplacement,
  answerSession,
  documentReplacements,
  resetTestAccount,
  signedInAs,
  TestAccountProvider,
} from "../fixtures/account-provider";

/**
 * The coach's one conversation and the two ways it is shown.
 *
 * The whole reason it lives in the layout is that neither minimizing nor
 * expanding to `/coach` may throw away what the user typed, the reply on its
 * way or a review waiting to be approved — so the assertions below are about
 * one subtree surviving both, about exactly one sender and one approval
 * existing for it, and about who is offered a coach at all. A deployment with
 * no model, a signed-out device and the logger get nothing. An account change
 * takes the last conversation away at once and replaces the document, so the
 * next account's coach starts in a document of its own.
 */

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
const nav = vi.hoisted(() => ({ pathname: "/today" }));
// The conversation is a lazily loaded chunk in the app; here it is already
// loaded, because these cases are about what it does, not how it arrives.
vi.mock("next/dynamic", async () =>
  (await import("../fixtures/eager-dynamic")).eagerCoachConversation(),
);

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

/** The queue belongs to the layout; the host only needs a state to read. */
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
const OTHER_USER = "01936b3c-0000-7000-8000-00000000b002";
const THREAD = "01936b3c-0000-7000-8000-00000000b003";
const REPLY = "01936b3c-0000-7000-8000-00000000b004";
const CYCLE = "01936b3c-0000-7000-8000-00000000b005";
const REQUEST = "01936b3c-0000-7000-8000-00000000b006";
const PROPOSAL = "01936b3c-0000-7000-8000-00000000b007";
const PLANNED = "01936b3c-0000-7000-8000-00000000b008";
const EXERCISE = "01936b3c-0000-7000-8000-00000000b009";
const AT = "2026-09-13T10:00:00.000Z";
const HASH = "a".repeat(64);

type Call = { url: string; method: string };
let calls: Call[] = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const thread = () => ({ id: THREAD, cycleId: null, createdAt: AT, updatedAt: AT });

const replyMessage = (text: string, status: "completed" | "pending" = "completed") => ({
  id: REPLY,
  threadId: THREAD,
  requestId: REQUEST,
  role: "assistant" as const,
  text,
  status,
  deadlineAt: null,
  aiRunId: null,
  proposalId: null,
  createdAt: AT,
  completedAt: status === "completed" ? AT : null,
});

/** An edit the coach offers, in the shape the review card can approve. */
const editProposal = () => ({
  proposalId: PROPOSAL,
  requestId: REQUEST,
  kind: "edit" as const,
  cycleId: CYCLE,
  expectedRevision: 3,
  contextHash: HASH,
  reason: "Your last three sets were all at the top of the range.",
  preview: {
    kind: "edit" as const,
    cycleId: CYCLE,
    expectedRevision: 3,
    contextHash: HASH,
    unit: "kg" as const,
    changes: [
      {
        plannedExerciseId: PLANNED,
        dayOffset: 2,
        exerciseName: "Back Squat",
        mode: "permission" as const,
        before: {
          exerciseId: EXERCISE,
          sets: 3,
          repMin: 8,
          repMax: 8,
          targetLoad: 60,
          targetDurationSeconds: null,
        },
        after: {
          exerciseId: EXERCISE,
          sets: 3,
          repMin: 8,
          repMax: 8,
          targetLoad: 62.5,
          targetDurationSeconds: null,
        },
        why: ["linear", 2.5],
      },
    ],
    warnings: [],
  },
});

type Options = {
  aiEnabled?: boolean;
  /** What `POST .../messages` answers with, or a promise that never settles. */
  onSend?: () => Response | Promise<Response>;
  messages?: () => unknown[];
};

function stubNetwork({ aiEnabled = true, onSend, messages }: Options = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ url, method });

      if (url.startsWith("/api/onboarding/status"))
        return Promise.resolve(
          json({ onboarded: true, unitSystem: "metric", coachName: "Kai", aiEnabled }),
        );
      if (url === "/api/coach/threads" && method === "GET")
        return Promise.resolve(json({ threads: [] }));
      if (url === "/api/coach/threads" && method === "POST")
        return Promise.resolve(json({ thread: thread() }, 201));
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return Promise.resolve(
          json({ thread: thread(), messages: messages?.() ?? [] }),
        );
      if (url === `/api/coach/threads/${THREAD}/messages` && method === "POST")
        return Promise.resolve(
          onSend?.() ??
            json({
              replayed: false,
              message: replyMessage("Squats first."),
              proposal: null,
            }),
        );
      if (url === `/api/cycles/${CYCLE}/changes/apply`)
        return Promise.resolve(
          json({
            replayed: false,
            result: {
              kind: "edit",
              cycleId: CYCLE,
              appliedAt: "2026-09-13T11:00:00.000Z",
              revision: 4,
              changes: [],
              consumed: [],
            },
          }),
        );
      throw new Error(`unexpected ${method} ${url}`);
    }),
  );
}

function renderHost({
  signedIn = true,
  pathname = "/today",
  extra = null,
  network,
}: {
  signedIn?: boolean;
  pathname?: string;
  extra?: ReactNode;
  network?: Options;
} = {}) {
  nav.pathname = pathname;
  if (signedIn) document.cookie = `cyclefit_user=${USER}`;
  stubNetwork(network);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  /** The layout: the route's own children, then the host beside them. */
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      {extra}
      {nav.pathname === "/coach" ? (
        <CoachScreen
          userId={USER}
          coachName="Kai"
          aiEnabled={network?.aiEnabled ?? true}
        />
      ) : null}
      <CoachHost />
    </QueryClientProvider>
  );
  const view = render(tree(), { wrapper: TestAccountProvider });

  return {
    user: userEvent.setup(),
    queryClient,
    unmount: view.unmount,
    /** A client navigation: the layout stays, the route's children change. */
    navigate: (to: string) => {
      nav.pathname = to;
      view.rerender(tree());
    },
    /**
     * Someone else signs in on this browser — in another tab — and this tab is
     * focused again.
     */
    switchAccount: (to: string) => {
      allowDocumentReplacement();
      document.cookie = `cyclefit_user=${to}`;
      answerSession(signedInAs(to));
      window.dispatchEvent(new Event("focus"));
    },
  };
}

const bubble = () => screen.getByTestId("coach-bubble");
const panel = () => screen.getByTestId("coach-panel");
const input = () => screen.getByTestId("coach-input") as HTMLTextAreaElement;
const sendButton = () => screen.getByTestId("coach-send") as HTMLButtonElement;
const sends = () =>
  calls.filter((call) => call.url.endsWith("/messages") && call.method === "POST");

beforeEach(() => {
  calls = [];
  router.push.mockClear();
  router.refresh.mockClear();
  resetCoachPanel();
  resetUi();
});

/**
 * A screen width the panel can read, and change: jsdom has no `matchMedia`.
 * Only the panel's own query is answered.
 */
function screenWidth(px: number): { resize: (to: number) => void } {
  let width = px;
  const listeners = new Set<() => void>();
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      get matches() {
        return query === "(min-width: 768px)" && width >= 768;
      },
      media: query,
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) =>
        listeners.delete(listener),
    })),
  );
  return {
    resize: (to: number) => {
      width = to;
      for (const listener of listeners) listener();
    },
  };
}

/** The layout's other siblings: the page, the tab bar and the sheet host. */
const LAYOUT = (
  <>
    <div className="app-shell" data-testid="page">
      <button type="button" data-testid="page-button">
        Save
      </button>
    </div>
    <nav id="tabbar" data-testid="tabbar" />
    <Sheets />
  </>
);

const shell = () => screen.getByTestId("page");
const tabbar = () => screen.getByTestId("tabbar");
/** Whether the page behind is shut off: inert and held still. */
const pageHeld = () => ({
  shell: shell().hasAttribute("inert"),
  tabbar: tabbar().hasAttribute("inert"),
  body: document.body.style.position === "fixed",
});
const HELD = { shell: true, tabbar: true, body: true };
const FREE = { shell: false, tabbar: false, body: false };

afterEach(() => {
  cleanup();
  document.body.removeAttribute("style");
  resetTestAccount();
  document.cookie = "cyclefit_user=; max-age=0";
  vi.unstubAllGlobals();
});

describe("CoachHost", () => {
  it("offers nothing when this deployment has no model behind the coach", async () => {
    renderHost({ network: { aiEnabled: false } });

    // The read has to have answered before "nothing" means anything.
    await waitFor(() => {
      expect(calls.some((call) => call.url === "/api/onboarding/status")).toBe(true);
    });
    expect(screen.queryByTestId("coach-bubble")).toBeNull();
    expect(screen.queryByTestId("coach-panel")).toBeNull();
  });

  it("offers nothing before sign-in, and asks nothing of the server", async () => {
    renderHost({ signedIn: false });

    await waitFor(() => {
      expect(screen.queryByTestId("coach-bubble")).toBeNull();
    });
    expect(calls).toEqual([]);
  });

  it.each(["/workout", "/workout/live"])(
    "stays mounted but out of sight on %s",
    async (pathname) => {
      openCoach();
      renderHost({ pathname });

      // Hidden rather than gone: a proposal made before starting the workout is
      // still there when the user comes back for it.
      const opener = await screen.findByTestId("coach-bubble");
      expect(opener.hasAttribute("hidden")).toBe(true);
      expect(panel().hasAttribute("hidden")).toBe(true);
      expect(screen.getByTestId("coach-input")).toBeTruthy();
    },
  );

  it("opens on the bubble, named after the coach, with focus in the box", async () => {
    const { user } = renderHost();

    const opener = await screen.findByTestId("coach-bubble");
    expect(opener.getAttribute("aria-label")).toBe("Ask Kai");
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    // Mounted from the start, hidden until asked for.
    expect(panel().hasAttribute("hidden")).toBe(true);

    await user.click(opener);

    expect(panel().hasAttribute("hidden")).toBe(false);
    expect(panel().getAttribute("aria-label")).toBe("Kai");
    expect(opener.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(input());
  });

  it("is non-modal at 768px and wider, leaving the page behind it usable", async () => {
    screenWidth(768);
    const { user } = renderHost({ extra: LAYOUT });

    await user.click(await screen.findByTestId("coach-bubble"));

    expect(panel().getAttribute("aria-modal")).toBe("false");
    expect(pageHeld()).toEqual(FREE);
  });

  it("is modal below 768px: the page behind is inert and held still, and Tab stays inside", async () => {
    screenWidth(767);
    const { user } = renderHost({ extra: LAYOUT });

    await user.click(await screen.findByTestId("coach-bubble"));

    expect(panel().getAttribute("aria-modal")).toBe("true");
    expect(pageHeld()).toEqual(HELD);
    // The shell and the tab bar only: the panel and the sheet host stay live.
    expect(document.querySelectorAll("[inert]")).toHaveLength(2);

    // Shift+Tab from the first stop wraps to the last one inside the panel.
    const minimize = screen.getByTestId("coach-panel-minimize");
    screen.getByTestId("coach-panel-expand").focus();
    await user.tab({ shift: true });
    expect(panel().contains(document.activeElement)).toBe(true);
    minimize.focus();
    for (let i = 0; i < 12; i += 1) {
      await user.tab();
      expect(panel().contains(document.activeElement)).toBe(true);
    }
  });

  it.each([
    ["the minimize button", "minimize"],
    ["Escape", "escape"],
    ["expanding to the full page", "expand"],
    ["a route that hides the panel", "workout"],
    ["a resize to 768px", "resize"],
    ["unmounting", "unmount"],
  ] as const)(
    "lets the page go again on every way out of the modal panel: %s",
    async (_name, exit) => {
      const width = screenWidth(375);
      const { user, navigate, unmount } = renderHost({ extra: LAYOUT });

      await user.click(await screen.findByTestId("coach-bubble"));
      expect(pageHeld()).toEqual(HELD);

      if (exit === "minimize")
        await user.click(screen.getByTestId("coach-panel-minimize"));
      if (exit === "escape") await user.keyboard("{Escape}");
      if (exit === "expand") act(() => navigate("/coach"));
      if (exit === "workout") act(() => navigate("/workout"));
      if (exit === "resize") act(() => width.resize(1280));
      if (exit === "unmount") {
        unmount();
        expect(document.body.style.position).toBe("");
        return;
      }

      expect(pageHeld()).toEqual(FREE);
    },
  );

  it("hands focus back to an entry card in the page only once the page behind is live again", async () => {
    screenWidth(375);
    const { user } = renderHost({
      pathname: "/plan/cyc-1",
      extra: (
        <>
          <div className="app-shell" data-testid="page">
            <CoachEntry
              coachName="Kai"
              subtitle="Questions about this plan"
              testId="cycle-coach-entry"
              cycleId="cyc-1"
            />
          </div>
          <nav id="tabbar" data-testid="tabbar" />
          <Sheets />
        </>
      ),
    });
    const entry = screen.getByTestId("cycle-coach-entry");
    // A browser refuses focus inside an inert subtree; jsdom does not, so the
    // state of the page is read at the moment focus is handed back.
    const seen: ReturnType<typeof pageHeld>[] = [];
    const focus = entry.focus.bind(entry);
    entry.focus = (options?: FocusOptions) => {
      seen.push(pageHeld());
      focus(options);
    };

    await user.click(entry);
    expect(pageHeld()).toEqual(HELD);
    await user.click(screen.getByTestId("coach-panel-minimize"));

    expect(seen.at(-1)).toEqual(FREE);
    expect(document.activeElement).toBe(entry);
  });

  it("closes a modal panel when the route changes under it", async () => {
    screenWidth(375);
    const { user, navigate } = renderHost({ extra: LAYOUT });

    await user.click(await screen.findByTestId("coach-bubble"));
    expect(pageHeld()).toEqual(HELD);
    act(() => navigate("/plan"));

    expect(panel().hasAttribute("hidden")).toBe(true);
    expect(pageHeld()).toEqual(FREE);
  });

  it("keeps a wide panel open across a route change, beside the new page", async () => {
    screenWidth(1280);
    const { user, navigate } = renderHost({ extra: LAYOUT });

    await user.click(await screen.findByTestId("coach-bubble"));
    act(() => navigate("/plan"));

    expect(panel().hasAttribute("hidden")).toBe(false);
  });

  it("wraps Tab inside a modal panel even from a spot that is not a stop", async () => {
    screenWidth(375);
    const { user } = renderHost({ extra: LAYOUT });

    await user.click(await screen.findByTestId("coach-bubble"));
    // Where a script can leave focus: on the frame itself, before every stop.
    panel().tabIndex = -1;
    panel().focus();
    await user.tab({ shift: true });

    expect(panel().contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(panel());
  });

  it("comes back modal when a resize crosses below 768px with the panel open", async () => {
    const width = screenWidth(1280);
    const { user } = renderHost({ extra: LAYOUT });

    await user.click(await screen.findByTestId("coach-bubble"));
    expect(pageHeld()).toEqual(FREE);

    act(() => width.resize(500));

    expect(panel().getAttribute("aria-modal")).toBe("true");
    expect(pageHeld()).toEqual(HELD);
  });

  it("keeps the composer out of the scrolling transcript, and says what the keyboard covers", async () => {
    const { user } = renderHost();

    await user.click(await screen.findByTestId("coach-bubble"));

    // The composer is a sibling of the scroller rather than its last child, so
    // no length of transcript can push it off the panel.
    expect(input().closest('[data-testid="coach-footer"]')).not.toBeNull();
    expect(input().closest('[data-testid="coach-transcript"]')).toBeNull();
    const scroll = panel().querySelector('[data-testid="coach-transcript"]');
    expect(scroll).not.toBeNull();
    expect(scroll!.contains(screen.getByTestId("coach-messages"))).toBe(true);

    // The overlap the panel lifts itself by. jsdom has no visual viewport, which
    // is the desktop answer too: nothing is covered.
    expect(panel().style.getPropertyValue("--kb")).toBe("0px");
  });

  it("keeps the draft through a minimize, and hands focus back to the bubble", async () => {
    const { user } = renderHost();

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
    const { user, navigate } = renderHost({ pathname: "/plan/cyc-1" });

    await user.click(await screen.findByTestId("coach-bubble"));
    await user.type(input(), "Can I go up next time?");
    await user.click(screen.getByTestId("coach-panel-minimize"));

    // The host is mounted by the layout, which a route change does not
    // remount — so what was typed on the plan is still there on Today.
    act(() => navigate("/today"));

    await user.click(bubble());
    expect(input().value).toBe("Can I go up next time?");
  });

  it("says on the bubble that a change is waiting to be approved", async () => {
    const { user } = renderHost();

    await user.click(await screen.findByTestId("coach-bubble"));
    act(() => setCoachProposalPending(true));

    expect(bubble().getAttribute("aria-label")).toBe("Ask Kai, 1 change waiting");
    expect(bubble().hasAttribute("data-waiting")).toBe(true);

    act(() => setCoachProposalPending(false));
    expect(bubble().getAttribute("aria-label")).toBe("Ask Kai");
  });

  it("minimizes on Escape from inside the panel", async () => {
    const { user } = renderHost();

    await user.click(await screen.findByTestId("coach-bubble"));
    expect(panel().hasAttribute("hidden")).toBe(false);

    await user.keyboard("{Escape}");

    expect(panel().hasAttribute("hidden")).toBe(true);
    expect(document.activeElement).toBe(bubble());
  });

  it("minimizes on Escape after focus has moved into the page behind a wide panel, and focus returns to the bubble", async () => {
    screenWidth(1280);
    const { user } = renderHost({ extra: LAYOUT });

    await user.click(await screen.findByTestId("coach-bubble"));
    screen.getByTestId("page-button").focus();

    await user.keyboard("{Escape}");

    expect(panel().hasAttribute("hidden")).toBe(true);
    expect(document.activeElement).toBe(bubble());
  });

  it("lets an open sheet take Escape first, and minimizes only on the next press", async () => {
    screenWidth(375);
    const { user } = renderHost({ extra: LAYOUT });

    await user.click(await screen.findByTestId("coach-bubble"));
    act(() => {
      openSheet(() => <p data-testid="a-sheet">Sheet</p>);
    });
    expect(screen.getByTestId("a-sheet")).toBeTruthy();
    // A sheet over the modal panel shares one page hold with it.
    expect(document.body.style.position).toBe("fixed");

    await user.keyboard("{Escape}");

    expect(screen.queryByTestId("a-sheet")).toBeNull();
    expect(panel().hasAttribute("hidden")).toBe(false);
    expect(document.body.style.position).toBe("fixed");

    await user.keyboard("{Escape}");

    expect(panel().hasAttribute("hidden")).toBe(true);
    expect(document.body.style.position).toBe("");
  });

  it("leaves the panel open on Escape while a locked sheet refuses it", async () => {
    screenWidth(1280);
    const { user } = renderHost({ extra: LAYOUT });

    await user.click(await screen.findByTestId("coach-bubble"));
    act(() => {
      openSheet(() => <p data-testid="a-sheet">Sheet</p>, { locked: true });
    });

    await user.keyboard("{Escape}");

    expect(screen.getByTestId("a-sheet")).toBeTruthy();
    expect(panel().hasAttribute("hidden")).toBe(false);
  });

  it("opens over the screen the entry card is on, with that cycle as context", async () => {
    const { user } = renderHost({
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
    stubNetwork();
    const queryClient = new QueryClient();

    const html = renderToStaticMarkup(
      <TestAccountProvider>
        <QueryClientProvider client={queryClient}>
          <CoachHost />
        </QueryClientProvider>
      </TestAccountProvider>,
    );

    // No owner on the server, and none during hydration either: the host
    // fills in after it, which is why there is nothing to mismatch.
    expect(html).toBe("");
  });
});

describe("expanding the coach to the whole screen and back", () => {
  it("keeps the composer, the thread and the unapproved proposal, asks once, and comes back to the bubble rather than an open panel", async () => {
    const { user, navigate } = renderHost({
      network: {
        onSend: () =>
          json({
            replayed: false,
            message: replyMessage("Add 2.5 kg next time."),
            proposal: editProposal(),
          }),
        messages: () => [replyMessage("Add 2.5 kg next time.")],
      },
    });

    await user.click(await screen.findByTestId("coach-bubble"));
    await user.type(input(), "Am I ready to go heavier?");
    await user.click(sendButton());

    expect(await screen.findByTestId("coach-proposal")).toBeTruthy();
    // The next question, typed and not yet sent.
    await user.type(input(), "And my shoulder?");
    const composerBefore = input();
    const reviewBefore = screen.getByTestId("coach-proposal-review");

    act(() => navigate("/coach"));

    // The same elements, not new ones that happen to look the same: that is
    // what makes the draft, the answer and the whole review subtree — including
    // whatever has been ticked inside it — survive rather than be restored.
    expect(input()).toBe(composerBefore);
    expect(input().value).toBe("And my shoulder?");
    expect(screen.getByTestId("coach-proposal-review")).toBe(reviewBefore);
    expect(screen.getByTestId("coach-reply").textContent).toContain("2.5 kg");

    act(() => navigate("/today"));

    // Expanding closed the panel: leaving the page shows the bubble, not the
    // panel springing back over Today.
    expect(panel().hasAttribute("hidden")).toBe(true);
    expect(bubble().hasAttribute("hidden")).toBe(false);
    expect(bubble().hasAttribute("data-tucked")).toBe(false);
    expect(getCoachPanel().open).toBe(false);

    await user.click(bubble());

    expect(input()).toBe(composerBefore);
    expect(input().value).toBe("And my shoulder?");
    expect(screen.getByTestId("coach-proposal-review")).toBe(reviewBefore);

    await user.click(screen.getByTestId("coach-proposal-approve"));
    // Settled: the conversation stops offering it, and so does the bubble.
    await waitFor(() => {
      expect(screen.queryByTestId("coach-proposal")).toBeNull();
    });
    expect(bubble().getAttribute("aria-label")).toBe("Ask Kai");

    // One sender and one approval path, however many times the view changed.
    expect(sends()).toHaveLength(1);
    expect(
      calls.filter((call) => call.url === `/api/cycles/${CYCLE}/changes/apply`),
    ).toHaveLength(1);
  });

  it("shows an update-the-app card for an unknown kind without flagging a review waiting", async () => {
    const { user } = renderHost({
      network: {
        onSend: () =>
          json({
            replayed: false,
            message: replyMessage("I can remove that plan for you."),
            proposal: { proposalId: PROPOSAL, requestId: REQUEST, kind: "delete" },
          }),
        messages: () => [replyMessage("I can remove that plan for you.")],
      },
    });

    await user.click(await screen.findByTestId("coach-bubble"));
    await user.type(input(), "Remove my plan");
    await user.click(sendButton());

    expect(await screen.findByTestId("coach-proposal-unsupported")).toBeTruthy();
    expect(screen.queryByTestId("coach-proposal-approve")).toBeNull();
    // Nothing here can be approved, so the minimized bubble has nothing to announce.
    expect(getCoachPanel().pendingProposal).toBe(false);
  });

  it("does not start a second reply when the view changes mid-answer", async () => {
    let answer: (() => void) | null = null;
    const pendingSend = new Promise<Response>((resolve) => {
      answer = () =>
        resolve(
          json({
            replayed: false,
            message: replyMessage("Squats first."),
            proposal: null,
          }),
        );
    });

    const { user, navigate } = renderHost({
      network: {
        onSend: () => pendingSend,
        messages: () => [replyMessage("Squats first.")],
      },
    });

    await user.click(await screen.findByTestId("coach-bubble"));
    await user.type(input(), "What now?");
    await user.click(sendButton());

    expect(await screen.findByTestId("coach-local-question")).toBeTruthy();

    act(() => navigate("/coach"));
    act(() => navigate("/today"));

    expect(sends()).toHaveLength(1);
    // The reply that was in flight across both switches lands on the screen
    // that asked for it, once.
    await act(async () => {
      answer?.();
      await pendingSend;
    });
    expect(await screen.findByTestId("coach-reply")).toBeTruthy();
    expect(sends()).toHaveLength(1);
  });

  it("swaps the panel's dialog for the route's own landmark", async () => {
    const { user, navigate } = renderHost();

    await user.click(await screen.findByTestId("coach-bubble"));
    expect(panel().getAttribute("role")).toBe("dialog");

    act(() => navigate("/coach"));

    const frame = panel();
    expect(frame.getAttribute("role")).toBe("main");
    expect(frame.hasAttribute("aria-modal")).toBe(false);
    expect(frame.getAttribute("data-presentation")).toBe("full");
    expect(frame.hasAttribute("hidden")).toBe(false);
    // One main landmark: the route's own loading frame has stepped aside.
    expect(screen.queryByTestId("coach-route-loading")).toBeNull();
    expect(document.querySelectorAll("main, [role='main']")).toHaveLength(1);
    // The bubble has no corner to sit in here.
    expect(bubble().hasAttribute("hidden")).toBe(true);

    act(() => navigate("/today"));
    expect(panel().getAttribute("role")).toBe("dialog");
    expect(panel().getAttribute("data-presentation")).not.toBe("full");
  });

  it("opens on a direct address, with no panel ever having been opened", async () => {
    renderHost({ pathname: "/coach" });

    const frame = await screen.findByTestId("coach-panel");
    expect(frame.getAttribute("role")).toBe("main");
    expect(screen.getByTestId("coach-input")).toBeTruthy();
    // Named by what the server verified rather than by a client guess.
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Kai");
  });
});

describe("another account on the same browser", () => {
  it("never shows the last conversation, and drops its cached threads", async () => {
    const { user, queryClient, switchAccount } = renderHost();

    await user.click(await screen.findByTestId("coach-bubble"));
    await user.type(input(), "Can I go up next time?");
    await waitFor(() => {
      expect(queryClient.getQueryData(coachKeys.lists(USER))).toBeDefined();
    });

    act(() => switchAccount(OTHER_USER));

    // The conversation is gone at once, not merely hidden: a draft is the most
    // personal thing on this screen. The document is replaced for the next
    // account, which asks for a coach of its own, exactly as a fresh device
    // would.
    expect(screen.queryByTestId("coach-input")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain(
      "Checking which account is signed in",
    );
    expect(documentReplacements()).toHaveLength(1);
    expect(getCoachPanel().open).toBe(false);
    expect(queryClient.getQueryData(coachKeys.lists(USER))).toBeUndefined();
    expect(queryClient.getQueryData(coachKeys.lists(OTHER_USER))).toBeUndefined();
  });

  it("lets no reply from the previous account reach the new one", async () => {
    let answer: (() => void) | null = null;
    const pendingSend = new Promise<Response>((resolve) => {
      answer = () =>
        resolve(
          json({
            replayed: false,
            message: replyMessage("The last account's answer."),
            proposal: editProposal(),
          }),
        );
    });

    const { user, queryClient, switchAccount } = renderHost({
      network: {
        onSend: () => pendingSend,
        messages: () => [replyMessage("The last account's answer.")],
      },
    });

    await user.click(await screen.findByTestId("coach-bubble"));
    await user.type(input(), "What now?");
    await user.click(sendButton());
    expect(await screen.findByTestId("coach-local-question")).toBeTruthy();

    act(() => switchAccount(OTHER_USER));
    await act(async () => {
      answer?.();
      await pendingSend;
    });

    // It resolved into a tree that is no longer mounted and a cache key nobody
    // reads. Nothing of it is on screen, and no review is offered.
    expect(screen.queryByTestId("coach-reply")).toBeNull();
    expect(screen.queryByTestId("coach-proposal")).toBeNull();
    expect(getCoachPanel().pendingProposal).toBe(false);
    expect(queryClient.getQueryData(coachKeys.thread(USER, THREAD))).toBeUndefined();
  });
});

describe("when the deployment status read fails", () => {
  it("keeps the conversation that is already open", async () => {
    const { user, queryClient } = renderHost();

    await user.click(await screen.findByTestId("coach-bubble"));
    await user.type(input(), "Can I go up next time?");

    // The phone walks out of signal and the status read is retried.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ["onboarding"] });
    });

    expect(screen.queryByTestId("coach-panel")).not.toBeNull();
    expect(input().value).toBe("Can I go up next time?");
  });
});
