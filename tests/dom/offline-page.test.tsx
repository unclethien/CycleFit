import { cleanup, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import OfflinePage from "@/app/~offline/page";
import { offlineDestinationFor } from "@/features/offline/offline-destination";

/**
 * The offline page is one static document the service worker serves for every
 * page that only loads online, so the address bar still holds where the lifter
 * was going. The page names that place from a closed list, on the device, and
 * never prints the address itself.
 */

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

function openAt(path: string): void {
  window.history.replaceState(null, "", path);
  render(<OfflinePage />);
}

describe("where the lifter was going", () => {
  it.each([
    ["/plan", "Plan"],
    ["/plan/01936b3c-0000-7000-8000-0000000000d1", "Plan"],
    ["/library/barbell-back-squat", "Library"],
    ["/history/01936b3c-0000-7000-8000-0000000000aa", "History"],
    ["/stats?tab=body", "Stats"],
    ["/settings", "Settings"],
    ["/coach", "Coach"],
    ["/inspiration", "Inspiration"],
    ["/review/01936b3c-0000-7000-8000-0000000000c1?measure=1", "Cycle review"],
  ])("names %s as %s", (path, label) => {
    openAt(path);

    expect(screen.getByTestId("offline-destination").textContent).toBe(
      `${label} needs a connection, but logging a workout does not.`,
    );
  });

  it("says the generic sentence for an address it does not know, and never prints it", () => {
    openAt("/somewhere-else/%3Cb%3Eraw%3C%2Fb%3E");

    const sentence = screen.getByTestId("offline-destination").textContent ?? "";
    expect(sentence).toBe(
      "This screen needs a connection, but logging a workout does not.",
    );
    expect(document.body.textContent).not.toContain("somewhere");
    expect(document.body.textContent).not.toContain("raw");
  });

  it("says the generic sentence when the offline page is opened by its own address", () => {
    openAt("/~offline");

    expect(screen.getByTestId("offline-destination").textContent).toMatch(
      /^This screen needs a connection/,
    );
  });

  it("is one static document: the server render names no place", () => {
    window.history.replaceState(null, "", "/library");
    const html = renderToStaticMarkup(<OfflinePage />);

    expect(html).toContain("This screen needs a connection");
    expect(html).not.toContain("Library");
  });

  it("keeps the way back to Today", () => {
    openAt("/stats");

    const link = screen.getByRole("link", { name: "Go to Today" });
    expect(link.getAttribute("href")).toBe("/today");
  });
});

describe("the closed list", () => {
  it("matches the first segment exactly, not by prefix", () => {
    expect(offlineDestinationFor("/planner")).toBeNull();
    expect(offlineDestinationFor("/library-old")).toBeNull();
    expect(offlineDestinationFor("/")).toBeNull();
    expect(offlineDestinationFor("/Plan")).toBeNull();
  });
});
