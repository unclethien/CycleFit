import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { StatusRow } from "@/components/ui/status-row";

/**
 * The one line a screen uses to say that something is wrong: nothing at all
 * when nothing is, and one live region when something is.
 */

describe("StatusRow", () => {
  it("keeps an empty live region mounted and shows no row while there is nothing to say", () => {
    const { container, rerender } = render(<StatusRow message={null} />);
    const region = container.querySelector("[role=status]");
    expect(region).not.toBeNull();
    expect(region?.textContent).toBe("");
    expect(screen.queryByTestId("status-row")).toBeNull();

    rerender(<StatusRow message={undefined} />);
    expect(screen.queryByTestId("status-row")).toBeNull();

    rerender(<StatusRow message="   " />);
    expect(screen.queryByTestId("status-row")).toBeNull();
    expect(container.querySelector("[role=status]")).toBe(region);
  });

  it("renders a new message inside the region that was already mounted", () => {
    const { container, rerender } = render(<StatusRow message={null} />);
    const region = container.querySelector("[role=status]");

    rerender(<StatusRow message="Sync failed · 1 change" tone="failed" />);

    expect(container.querySelector("[role=status]")).toBe(region);
    expect(region?.contains(screen.getByTestId("status-row"))).toBe(true);
    expect(region?.textContent).toBe("Sync failed · 1 change");
  });

  it("says its message once, in one polite live region", () => {
    const { container } = render(<StatusRow message="Offline. Sets are saved here." />);

    const region = container.querySelector("[role=status]");
    expect(region?.getAttribute("aria-live")).toBe("polite");
    expect(region?.getAttribute("aria-atomic")).toBe("true");
    expect(screen.getByTestId("status-row").textContent).toBe(
      "Offline. Sets are saved here.",
    );
    expect(
      container.querySelectorAll("[aria-live], [role=alert], [role=status]"),
    ).toHaveLength(1);
  });

  it("carries its tone for the stylesheet, defaulting to a warning", () => {
    const { rerender } = render(<StatusRow message="Offline" />);
    expect(screen.getByTestId("status-row").getAttribute("data-tone")).toBe("warn");

    rerender(<StatusRow message="Sync failed" tone="failed" />);
    expect(screen.getByTestId("status-row").getAttribute("data-tone")).toBe("failed");
  });

  it("offers one action as a button and runs it", async () => {
    const onSelect = vi.fn();
    render(
      <StatusRow
        message="Sync failed"
        tone="failed"
        action={{ label: "Review", onSelect, testId: "status-review" }}
      />,
    );

    const button = screen.getByRole("button", { name: "Review" });
    expect(button).toBe(screen.getByTestId("status-review"));
    await userEvent.click(button);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("takes the caller's test id so two screens can tell their rows apart", () => {
    render(<StatusRow message="Offline" testId="workout-status" />);
    expect(screen.getByTestId("workout-status")).not.toBeNull();
    expect(screen.queryByTestId("status-row")).toBeNull();
  });
});
