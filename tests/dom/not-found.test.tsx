import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import AppNotFound, { metadata as appMetadata } from "@/app/(app)/not-found";
import RootNotFound, { metadata as rootMetadata } from "@/app/not-found";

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

/**
 * A link to nothing used to land on the framework's bare 404, which in the
 * installed app has no browser Back and, outside the signed-in layout, no tab
 * bar. Both boundaries now draw the app's own screen with the way home on it.
 */

describe.each([
  ["the signed-in boundary", AppNotFound],
  ["the root boundary", RootNotFound],
])("%s", (_name, Screen) => {
  it("says the page is gone, in plain words, under a single h1", () => {
    render(<Screen />);

    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("That page is not here");
    expect(screen.getAllByRole("heading")).toHaveLength(1);
    expect(screen.getByTestId("not-found").textContent).not.toContain("—");
  });

  it("leads back to Today first and to Plan second, without a bar's help", () => {
    render(<Screen />);

    expect(screen.getByTestId("not-found-today").getAttribute("href")).toBe("/today");
    expect(screen.getByTestId("not-found-plan").getAttribute("href")).toBe("/plan");
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Go to Today",
      "Open Plan",
    ]);
  });
});

describe("the tab title of a page that is not there", () => {
  it.each([
    ["the signed-in boundary", appMetadata],
    ["the root boundary", rootMetadata],
  ])(
    "%s names it, so a tab is not left on the previous screen's title",
    (_name, meta) => {
      expect(meta.title).toBe("Page not found");
    },
  );
});
