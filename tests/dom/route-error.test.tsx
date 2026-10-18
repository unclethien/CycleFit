import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { RouteError } from "@/features/ui/route-error";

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
 * What every seated screen falls back to when its server render throws. The
 * files under src/app/(app) only hand this over.
 */

describe("a screen that could not load", () => {
  it("says so as an alert, takes focus, and offers Retry and the way back to Today", () => {
    const retry = vi.fn();
    render(<RouteError error={new Error("boom")} retry={retry} />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("This screen could not load");
    // Nothing of the error itself reaches the screen: its text is the server's.
    expect(alert.textContent).not.toContain("boom");
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "This screen could not load" }),
    );

    expect(screen.getByTestId("route-error-today").getAttribute("href")).toBe("/today");

    fireEvent.click(screen.getByTestId("route-error-retry"));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
