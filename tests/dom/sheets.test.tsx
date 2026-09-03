import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  TOAST_MS,
  closeAll,
  openSheet,
  resetUi,
  toast,
} from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { Toast } from "@/features/ui/toast";

/**
 * The sheet stack replaces Radix, so it has to earn the accessibility that
 * came with it: a dialog role, focus that moves in and comes back, a Tab that
 * cannot leave, Escape and the backdrop that close — and a lock that stops
 * all three. The toast is a live region with a fixed lifetime.
 */

afterEach(() => {
  resetUi();
  vi.useRealTimers();
});

describe("Sheets", () => {
  it("renders nothing until a sheet opens, then a modal dialog that takes focus", async () => {
    render(
      <>
        <button type="button">Opener</button>
        <Sheets />
      </>,
    );
    const opener = screen.getByRole("button", { name: "Opener" });
    opener.focus();
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => {
      openSheet((close) => (
        <>
          <h3>Pick one</h3>
          <button type="button" onClick={close}>
            First
          </button>
          <button type="button">Second</button>
        </>
      ));
    });

    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "First" }));
    expect(document.body.style.position).toBe("fixed");

    // Tab wraps inside the sheet in both directions.
    screen.getByRole("button", { name: "Second" }).focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "First" }));
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Second" }));

    // The sheet's own close hands focus back to whatever opened it.
    await userEvent.setup().click(screen.getByRole("button", { name: "First" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(document.body.style.position).toBe("");
  });

  it("closes the top sheet on Escape or the backdrop, unless it is locked", () => {
    render(<Sheets />);

    act(() => {
      openSheet(() => <p>Bottom</p>);
      openSheet(() => <p>Top</p>);
    });
    expect(screen.getAllByRole("dialog")).toHaveLength(2);
    // Only the top-most is the modal one.
    expect(
      screen.getAllByRole("dialog").map((dialog) => dialog.getAttribute("aria-modal")),
    ).toEqual(["false", "true"]);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByText("Bottom")).toBeTruthy();

    fireEvent.click(document.querySelector(".mback")!);
    expect(screen.queryByRole("dialog")).toBeNull();

    let handle!: ReturnType<typeof openSheet>;
    act(() => {
      handle = openSheet(() => <p>Locked</p>, { locked: true });
    });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(document.querySelector(".mback")!);
    expect(screen.getByRole("dialog")).toBeTruthy();

    act(() => handle.lock(false));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("renders a centred dialog without the grab handle", () => {
    render(<Sheets />);
    act(() => {
      openSheet(() => <p>Sure?</p>, { kind: "center" });
    });
    const dialog = screen.getByRole("dialog");
    expect(dialog.classList.contains("center")).toBe(true);
    expect(dialog.querySelector(".grab")).toBeNull();
    act(() => closeAll());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("dismisses on a downward swipe past the threshold, and springs back short of it", () => {
    vi.useFakeTimers();
    render(<Sheets />);
    act(() => {
      openSheet(() => <p>Swipe me</p>);
    });
    const sheet = screen.getByRole("dialog");

    fireEvent.touchStart(sheet, { touches: [{ clientY: 100 }] });
    fireEvent.touchMove(sheet, { touches: [{ clientY: 150 }] });
    fireEvent.touchEnd(sheet);
    expect(sheet.style.transform).toBe("");
    expect(screen.getByRole("dialog")).toBeTruthy();

    fireEvent.touchStart(sheet, { touches: [{ clientY: 100 }] });
    fireEvent.touchMove(sheet, { touches: [{ clientY: 260 }] });
    fireEvent.touchEnd(sheet);
    expect(sheet.style.transform).toBe("translateY(110%)");
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Toast", () => {
  it("announces the message in a live region and clears it after its lifetime", () => {
    vi.useFakeTimers();
    render(<Toast />);
    const region = screen.getByRole("status");
    expect(region.className).toBe("");

    act(() => toast("Saved"));
    expect(region.textContent).toBe("Saved");
    expect(region.className).toBe("show");

    // A second message replaces the first and restarts the clock.
    act(() => {
      vi.advanceTimersByTime(TOAST_MS - 100);
      toast("Saved again");
      vi.advanceTimersByTime(TOAST_MS - 100);
    });
    expect(region.textContent).toBe("Saved again");

    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(region.textContent).toBe("");
    expect(region.className).toBe("");
  });
});
