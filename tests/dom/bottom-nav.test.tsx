import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BottomNav } from "@/features/navigation/bottom-nav";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * The bar is presentation over the current path plus one fact from the offline
 * store — whether a workout is under way. Worth pinning: the five slots and the
 * test ids the specs click, the active-tab rule (prefix match, so nested routes
 * light their section), and that the centre button reads Start or Resume from
 * the same resolver the logger uses.
 */

let pathname = "/today";
let cookieUserId: string | null = "user-1";
let activeSession: object | null = null;
let linkPending = false;

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
}));

vi.mock("next/link", () => ({
  useLinkStatus: () => ({ pending: linkPending }),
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

// Whether the sync engine can reach the server: the one signal the bar reads
// to mark the tabs whose pages only load online.
const sync = vi.hoisted(() => ({ reachable: true }));
vi.mock("@/features/offline/sync-engine-provider", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSyncEngine: () => ({ state: { reachable: sync.reachable } }),
}));

vi.mock("@/lib/auth/user-cookie", () => ({
  readUserIdCookie: () => cookieUserId,
}));

vi.mock("@/lib/offline/db", () => ({
  getOfflineDb: (userId: string) => ({ name: `db-${userId}` }),
  readSnapshot: () => Promise.resolve({ activeSession }),
}));

vi.mock("@/lib/offline/queue", () => ({
  listAllOps: () => Promise.resolve([]),
}));

vi.mock("@/lib/workouts/active-session", () => ({
  resolveActiveSession: (snapshot: { activeSession: object | null } | null) =>
    snapshot?.activeSession ?? null,
}));

function renderNav() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <BottomNav />
    </QueryClientProvider>,
    { wrapper: TestAccountProvider },
  );
}

function activeLabels(): string[] {
  return screen
    .getAllByRole("link")
    .filter((link) => link.getAttribute("aria-current") === "page")
    .map((link) => link.textContent ?? "");
}

beforeEach(() => {
  pathname = "/today";
  cookieUserId = "user-1";
  activeSession = null;
  linkPending = false;
  sync.reachable = true;
});

describe("bottom nav", () => {
  it("offers the five slots with the ids the specs click", () => {
    renderNav();

    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Today",
      "Plan",
      "Start",
      "Stats",
      "Library",
    ]);
    expect(screen.getByTestId("nav-today").getAttribute("href")).toBe("/today");
    expect(screen.getByTestId("nav-plan").getAttribute("href")).toBe("/plan");
    expect(screen.getByTestId("nav-start").getAttribute("href")).toBe("/workout");
    expect(screen.getByTestId("nav-stats").getAttribute("href")).toBe("/stats");
    expect(screen.getByTestId("library-link").getAttribute("href")).toBe("/library");
    expect(screen.queryByTestId("history-link")).toBeNull();
  });

  it("marks a tab while its screen is on the way, without announcing anything", () => {
    linkPending = true;
    renderNav();

    const marks = document.querySelectorAll(".nx-tab-pending");
    expect(marks).toHaveLength(5);
    for (const mark of marks) {
      expect(mark.getAttribute("aria-hidden")).toBe("true");
      expect(mark.hasAttribute("data-pending")).toBe(true);
    }
  });

  it("keeps the mark clear when nothing is pending", () => {
    renderNav();

    for (const mark of document.querySelectorAll(".nx-tab-pending")) {
      expect(mark.hasAttribute("data-pending")).toBe(false);
    }
  });

  it("marks exactly the current tab", () => {
    pathname = "/plan";
    renderNav();

    expect(activeLabels()).toEqual(["Plan"]);
  });

  it("lights a section from its nested routes", () => {
    pathname = "/library/barbell-back-squat";
    renderNav();

    expect(activeLabels()).toEqual(["Library"]);
  });

  it("keeps Stats lit on a workout opened from History", () => {
    // The session detail kept its own route when History became a segment of
    // Stats, so nothing about its path says Stats — the tab has to claim it, or
    // the bar goes dark on the screen History sends you to.
    pathname = "/history/01936b3c-0000-7000-8000-0000000000aa";
    renderNav();

    expect(activeLabels()).toEqual(["Stats"]);
  });

  it("lights only the centre button on the logger", () => {
    pathname = "/workout";
    renderNav();

    expect(activeLabels()).toEqual(["Start"]);
    expect(screen.getByTestId("nav-start").getAttribute("data-recording")).toBe(
      "false",
    );
  });

  it("does not light a tab from a route that merely shares its spelling", () => {
    // Prefix match must stop at a path boundary: /planning is not under /plan.
    pathname = "/planning";
    renderNav();

    expect(activeLabels()).toEqual([]);
  });

  it("says Resume, and pulses, while a workout is under way", async () => {
    activeSession = { id: "session-1" };
    renderNav();

    await waitFor(() =>
      expect(screen.getByTestId("nav-start").textContent).toBe("Resume"),
    );
    expect(screen.getByTestId("nav-start").getAttribute("data-recording")).toBe("true");
  });

  it("is hidden while a workout is open on the logger, so a mis-tap cannot leave it", async () => {
    activeSession = { id: "session-1" };
    pathname = "/workout";
    renderNav();

    await waitFor(() =>
      expect(screen.getByTestId("bottom-nav").hasAttribute("hidden")).toBe(true),
    );
    // Hidden from the tab order and the accessibility tree, not just the eye.
    expect(screen.queryAllByRole("link")).toEqual([]);
  });

  it("stays when the workout is open but the screen is another one", async () => {
    activeSession = { id: "session-1" };
    pathname = "/today";
    renderNav();

    await waitFor(() =>
      expect(screen.getByTestId("nav-start").textContent).toBe("Resume"),
    );
    expect(screen.getByTestId("bottom-nav").hasAttribute("hidden")).toBe(false);
  });

  it("stays on the Start tab while there is nothing to log yet", async () => {
    pathname = "/workout";
    renderNav();

    await waitFor(() => expect(screen.getAllByRole("link")).toHaveLength(5));
    expect(screen.getByTestId("bottom-nav").hasAttribute("hidden")).toBe(false);
    expect(screen.getByTestId("nav-start").getAttribute("aria-current")).toBe("page");
  });

  it("says Start when nobody is signed in on this device", () => {
    cookieUserId = null;
    renderNav();

    expect(screen.getByTestId("nav-start").textContent).toBe("Start");
    expect(screen.getByTestId("nav-start").getAttribute("data-recording")).toBe(
      "false",
    );
  });
});

describe("the tabs whose pages only load online", () => {
  const ONLINE_ONLY = ["nav-plan", "nav-stats", "library-link"];
  const OFFLINE_READY = ["nav-today", "nav-start"];

  it("say they need a connection while the server is out of reach, and stay links", () => {
    sync.reachable = false;
    renderNav();

    for (const id of ONLINE_ONLY) {
      const tab = screen.getByTestId(id);
      expect(tab.hasAttribute("data-needs-connection")).toBe(true);
      expect(tab.getAttribute("aria-label")).toMatch(/^\w+, needs connection$/);
      expect(tab.getAttribute("href")).not.toBeNull();
    }
    // Today and the workout open offline, so they carry no mark.
    for (const id of OFFLINE_READY) {
      const tab = screen.getByTestId(id);
      expect(tab.hasAttribute("data-needs-connection")).toBe(false);
      expect(tab.hasAttribute("aria-label")).toBe(false);
    }
    // The words are for the accessible name; the visible label stays the tab's,
    // and leads that name.
    expect(screen.getByRole("link", { name: "Plan, needs connection" })).toBeDefined();
    expect(screen.getByTestId("nav-plan").textContent).toBe("Plan");
  });

  it("carry no mark while the server answers", () => {
    renderNav();

    expect(document.querySelectorAll("[data-needs-connection]")).toHaveLength(0);
    expect(screen.getByTestId("nav-plan").textContent).toBe("Plan");
  });
});
