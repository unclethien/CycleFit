import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RouteError } from "@/features/ui/route-error";

const navigation = vi.hoisted(() => ({ pathname: "/plan" }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));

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
 * one file under src/app/(app) only hands this over.
 */

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  navigation.pathname = "/plan";
  log = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  log.mockRestore();
});

describe("a screen that could not load", () => {
  it("says so as an alert, takes focus, and offers Retry and the way back to Today", () => {
    const retry = vi.fn();
    render(<RouteError error={new Error("boom")} retry={retry} />);

    // The heading alone is the alert, and the same element takes the focus, so
    // a screen reader says it once.
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("This screen could not load");
    expect(alert.tagName).toBe("H1");
    expect(document.activeElement).toBe(alert);
    // Nothing of the error itself reaches the screen: its text is the server's.
    expect(screen.getByTestId("route-error").textContent).not.toContain("boom");

    expect(screen.getByTestId("route-error-today").getAttribute("href")).toBe("/today");

    fireEvent.click(screen.getByTestId("route-error-retry"));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("does not offer a way back to Today from Today itself, where Retry is the way out", () => {
    navigation.pathname = "/today";
    const retry = vi.fn();
    render(<RouteError error={new Error("boom")} retry={retry} />);

    expect(screen.queryByTestId("route-error-today")).toBeNull();
    fireEvent.click(screen.getByTestId("route-error-retry"));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("logs the error so its digest can be matched with the server's logs", () => {
    const error = Object.assign(new Error("boom"), { digest: "d1" });
    render(<RouteError error={error} retry={vi.fn()} />);

    expect(log).toHaveBeenCalledWith(error);
  });
});
