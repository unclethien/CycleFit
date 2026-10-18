import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Link from "next/link";
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  GUARD_ENTRY,
  guardDocumentId,
  useUnsavedGuard,
} from "@/features/cycles/use-unsaved-guard";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";

/**
 * The guard's three ways in, one at a time: a link, the browser's Back button
 * and the document going away. The editor test covers the guard wired to a real
 * form; these pin what the hook itself promises, including what it leaves alone.
 */

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/plan/new",
}));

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

function Harness({ initiallyUnsaved = true }: { initiallyUnsaved?: boolean }) {
  const [unsaved, setUnsaved] = useState(initiallyUnsaved);
  useUnsavedGuard(unsaved);
  return (
    <div>
      <Link href="/plan">Plan</Link>
      <Link href="/plan/new#top">Same page</Link>
      <a href="https://example.com/elsewhere">Elsewhere</a>
      <a href="/library" target="_blank" rel="noreferrer">
        New tab
      </a>
      <button type="button" onClick={() => setUnsaved(false)}>
        Save
      </button>
      <Sheets />
    </div>
  );
}

/**
 * Clicks and reports whether the guard held the click. The guard stops the
 * event in the capture phase at the document, so the observer sits beside it
 * there (registered later, so it runs after) and then stops jsdom from trying
 * to navigate.
 */
function click(target: HTMLElement, init: MouseEventInit = {}): boolean {
  let held = false;
  const observe = (event: MouseEvent) => {
    held = event.defaultPrevented;
    event.preventDefault();
  };
  document.addEventListener("click", observe, true);
  fireEvent.click(target, init);
  document.removeEventListener("click", observe, true);
  return held;
}

let pushState: ReturnType<typeof vi.spyOn>;
let go: ReturnType<typeof vi.spyOn>;
let back: ReturnType<typeof vi.spyOn>;

/** The browser's own count of entries; jsdom's keeps growing across cases. */
function historyLength(length: number): void {
  vi.spyOn(window.history, "length", "get").mockReturnValue(length);
}

beforeEach(() => {
  resetUi();
  router.push.mockClear();
  router.replace.mockClear();
  historyLength(5);
  // The guard compares links with the address bar, not with the router.
  window.history.replaceState(null, "", "/plan/new");
  pushState = vi.spyOn(window.history, "pushState");
  go = vi.spyOn(window.history, "go").mockImplementation(() => undefined);
  back = vi.spyOn(window.history, "back").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useUnsavedGuard", () => {
  it("holds a link to another page and asks, then goes on Discard and stays on Keep editing", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    expect(click(screen.getByText("Plan"))).toBe(true);
    const dialog = await screen.findByRole("dialog", { name: "Leave without saving?" });
    expect(router.push).not.toHaveBeenCalled();
    // Keeping the work is the focused answer.
    expect(document.activeElement?.getAttribute("data-testid")).toBe(
      "unsaved-guard-cancel",
    );

    await user.click(screen.getByTestId("unsaved-guard-cancel"));
    expect(dialog.isConnected).toBe(false);
    expect(router.push).not.toHaveBeenCalled();

    expect(click(screen.getByText("Plan"))).toBe(true);
    await user.click(await screen.findByTestId("unsaved-guard-confirm"));
    expect(router.push).toHaveBeenCalledWith("/plan");
  });

  it("leaves alone what is not leaving the page: same page, other sites, new tabs, modifier clicks", () => {
    render(<Harness />);

    expect(click(screen.getByText("Same page"))).toBe(false);
    expect(click(screen.getByText("Elsewhere"))).toBe(false);
    expect(click(screen.getByText("New tab"))).toBe(false);
    expect(click(screen.getByText("Plan"), { metaKey: true })).toBe(false);
    expect(click(screen.getByText("Plan"), { ctrlKey: true })).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks nothing once there is nothing unsaved", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByText("Save"));

    expect(click(screen.getByText("Plan"))).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks before the document is closed or reloaded, only while there is something unsaved", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const unloading = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unloading);
    expect(unloading.defaultPrevented).toBe(true);

    await user.click(screen.getByText("Save"));
    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
  });

  it("puts one extra history entry in front of the page and asks when Back lands on it", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    expect(pushState).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await screen.findByRole("dialog", { name: "Leave without saving?" });
    // The entry Back consumed is put back, so a second Back asks again.
    expect(pushState).toHaveBeenCalledTimes(2);
    expect(go).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("unsaved-guard-confirm"));
    // Over the entry and the page itself.
    expect(go).toHaveBeenCalledWith(-2);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("tags the entry it adds and keeps the router's own marks on it", () => {
    window.history.replaceState({ __NA: true }, "", "/plan/new");
    render(<Harness />);

    expect(window.history.state).toMatchObject({
      __NA: true,
      [GUARD_ENTRY]: guardDocumentId(),
    });
  });

  it("replaces the page with Today when there is no history behind it to step to", async () => {
    const user = userEvent.setup();
    historyLength(2);
    render(<Harness />);

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await user.click(await screen.findByTestId("unsaved-guard-confirm"));

    expect(go).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledWith("/today");
  });

  it("asks again when a Discard changed nothing and the page is still there", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<Harness />);

      act(() => {
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      await user.click(await screen.findByTestId("unsaved-guard-confirm"));
      expect(go).toHaveBeenCalledTimes(1);

      // While the way out is under way nothing asks again.
      expect(click(screen.getByText("Plan"))).toBe(false);

      // The page is still here, so the Back went nowhere: the guard is back on.
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(click(screen.getByText("Plan"))).toBe(true);
      await screen.findByRole("dialog", { name: "Leave without saving?" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("never stacks a second question on one that is open", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await screen.findByRole("dialog", { name: "Leave without saving?" });
    // Back again, and a link, with the question still up.
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(click(screen.getByText("Plan"))).toBe(true);

    expect(screen.getAllByRole("dialog")).toHaveLength(1);

    // Answered, it can be asked again.
    await user.click(screen.getByTestId("unsaved-guard-cancel"));
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await screen.findByRole("dialog", { name: "Leave without saving?" });
  });

  it("does not stack entries while the form stays dirty", () => {
    const { rerender } = render(<Harness />);
    rerender(<Harness />);

    expect(pushState).toHaveBeenCalledTimes(1);
  });

  it("steps over the leftover entry silently once the changes were saved", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByText("Save"));

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("steps over a leftover entry when a clean page opens on one", () => {
    window.history.replaceState({ [GUARD_ENTRY]: guardDocumentId() }, "", "/plan/new");
    render(<Harness initiallyUnsaved={false} />);

    expect(back).toHaveBeenCalledTimes(1);
  });

  it("steps over it once, though a development render mounts the page twice", () => {
    window.history.replaceState({ [GUARD_ENTRY]: guardDocumentId() }, "", "/plan/new");
    render(
      <StrictMode>
        <Harness initiallyUnsaved={false} />
      </StrictMode>,
    );

    expect(back).toHaveBeenCalledTimes(1);
  });

  it("does not step back from an entry a document before a reload tagged", () => {
    // The entry behind it belongs to the document that is gone, so stepping
    // onto it would be a full navigation to a page that is already here.
    window.history.replaceState(
      { [GUARD_ENTRY]: "an-earlier-document" },
      "",
      "/plan/new",
    );
    render(<Harness initiallyUnsaved={false} />);

    expect(back).not.toHaveBeenCalled();

    window.history.replaceState({ [GUARD_ENTRY]: true }, "", "/plan/new");
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(back).not.toHaveBeenCalled();
  });

  it("steps over a leftover entry Back lands on after the guard is gone", () => {
    render(<Harness initiallyUnsaved={false} />);
    expect(back).not.toHaveBeenCalled();

    window.history.replaceState({ [GUARD_ENTRY]: guardDocumentId() }, "", "/plan/new");
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    expect(back).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("tags its entry again when the router rewrites the state of the address it is on", () => {
    const { rerender } = render(<Harness />);
    expect(window.history.state).toMatchObject({ [GUARD_ENTRY]: guardDocumentId() });

    // A save in place pushes and refreshes the same address, which the router
    // turns into a rewrite of this entry's state, without our tag.
    window.history.replaceState({ __NA: true }, "", "/plan/new");
    rerender(<Harness />);

    expect(window.history.state).toMatchObject({
      __NA: true,
      [GUARD_ENTRY]: guardDocumentId(),
    });
  });

  it("does not tag an entry at another address after the page has moved on", () => {
    const { rerender } = render(<Harness />);

    window.history.replaceState({ __NA: true }, "", "/plan/someone-else");
    rerender(<Harness />);

    expect(window.history.state).toEqual({ __NA: true });
    window.history.replaceState(null, "", "/plan/new");
  });

  it("steps over two entries by the Navigation API's own count when it has one", async () => {
    const user = userEvent.setup();
    historyLength(2);
    Object.defineProperty(window, "navigation", {
      configurable: true,
      value: { currentEntry: { index: 2 } },
    });
    try {
      render(<Harness />);
      act(() => {
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      await user.click(await screen.findByTestId("unsaved-guard-confirm"));

      // The tab's length would say nothing is behind; the app's own entries say
      // there are two.
      expect(go).toHaveBeenCalledWith(-2);
      expect(router.replace).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(window, "navigation");
    }
  });

  it("goes to Today when the Navigation API says the app has nothing behind the page", async () => {
    const user = userEvent.setup();
    historyLength(9);
    Object.defineProperty(window, "navigation", {
      configurable: true,
      value: { currentEntry: { index: 1 } },
    });
    try {
      render(<Harness />);
      act(() => {
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      await user.click(await screen.findByTestId("unsaved-guard-confirm"));

      // Entries of other sites fill the tab's history, and none of them is ours.
      expect(go).not.toHaveBeenCalled();
      expect(router.replace).toHaveBeenCalledWith("/today");
    } finally {
      Reflect.deleteProperty(window, "navigation");
    }
  });

  it("does not step over its own entry while there are edits to lose", () => {
    render(<Harness />);

    expect(back).not.toHaveBeenCalled();
  });

  it("puts nothing in the history of a clean page", () => {
    render(<Harness initiallyUnsaved={false} />);

    expect(pushState).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(back).not.toHaveBeenCalled();
  });
});
