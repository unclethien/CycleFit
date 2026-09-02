import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { BottomNav } from "@/features/navigation/bottom-nav";

/**
 * The bar is pure presentation over the current path, so what is worth pinning
 * is the tab set, the test ids the specs click, and the active-tab rule —
 * prefix match, so nested routes light their section.
 */

let pathname = "/today";

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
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

function activeLabels(): string[] {
  return screen
    .getAllByRole("link")
    .filter((link) => link.getAttribute("aria-current") === "page")
    .map((link) => link.textContent ?? "");
}

describe("bottom nav", () => {
  it("offers the four tabs with the ids the specs click", () => {
    pathname = "/today";
    render(<BottomNav />);

    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Today",
      "Plan",
      "Library",
      "History",
    ]);
    expect(screen.getByTestId("nav-today").getAttribute("href")).toBe("/today");
    expect(screen.getByTestId("nav-plan").getAttribute("href")).toBe("/plan");
    expect(screen.getByTestId("library-link").getAttribute("href")).toBe("/library");
    expect(screen.getByTestId("history-link").getAttribute("href")).toBe("/history");
  });

  it("marks exactly the current tab", () => {
    pathname = "/plan";
    render(<BottomNav />);

    expect(activeLabels()).toEqual(["Plan"]);
  });

  it("lights a section from its nested routes", () => {
    pathname = "/history/01936b3c-0000-7000-8000-0000000000aa";
    render(<BottomNav />);

    expect(activeLabels()).toEqual(["History"]);
  });

  it("lights nothing on a route that belongs to no tab", () => {
    pathname = "/workout";
    render(<BottomNav />);

    expect(activeLabels()).toEqual([]);
  });

  it("does not light a tab from a route that merely shares its spelling", () => {
    // Prefix match must stop at a path boundary: /planning is not under /plan.
    pathname = "/planning";
    render(<BottomNav />);

    expect(activeLabels()).toEqual([]);
  });
});
