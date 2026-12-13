import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  closeAll,
  openSheet,
  resetUi,
  toast,
  toastDurationMs,
} from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { Toast } from "@/features/ui/toast";

/**
 * The sheet stack replaces Radix, so it has to earn the accessibility that
 * came with it: a dialog role and a name, focus that moves in (where the sheet
 * asks) and comes back, a Tab that cannot leave, Escape and the backdrop that
 * close — and a lock that stops all three. The toast is a live region with a
 * lifetime that grows with what it says.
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

    // Tab wraps inside the sheet in both directions, including from the frame itself.
    dialog.focus();
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Second" }));
    dialog.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "First" }));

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

    fireEvent.click(document.querySelector('[data-testid="sheet-backdrop"]')!);
    expect(screen.queryByRole("dialog")).toBeNull();

    let handle!: ReturnType<typeof openSheet>;
    act(() => {
      handle = openSheet(() => <p>Locked</p>, { locked: true });
    });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(document.querySelector('[data-testid="sheet-backdrop"]')!);
    expect(screen.getByRole("dialog")).toBeTruthy();

    act(() => handle.lock(false));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("names the dialog after its heading, and follows the heading when the body changes", async () => {
    render(<Sheets />);

    let handle!: ReturnType<typeof openSheet>;
    act(() => {
      handle = openSheet(() => (
        <>
          <h3>Pick one</h3>
          <h4>A subsection</h4>
        </>
      ));
    });
    expect(screen.getByRole("dialog", { name: "Pick one" })).toBeTruthy();

    // A heading that already has an id keeps it; the dialog points at it.
    act(() => handle.update(() => <h3 id="own-title">Pick two</h3>));
    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "Pick two" })).toBeTruthy();
    });
    expect(screen.getByRole("dialog").getAttribute("aria-labelledby")).toBe(
      "own-title",
    );

    act(() => closeAll());
    act(() => {
      openSheet(() => <h2>Centred</h2>, { kind: "center" });
    });
    expect(screen.getByRole("dialog", { name: "Centred" })).toBeTruthy();
  });

  it("names a sheet with no heading from its title", () => {
    render(<Sheets />);
    act(() => {
      openSheet(() => <p>Working</p>, { kind: "center", title: "Work timer" });
    });
    const dialog = screen.getByRole("dialog", { name: "Work timer" });
    expect(dialog.getAttribute("aria-labelledby")).toBeNull();
  });

  it("focuses the element marked data-autofocus, not the first one", async () => {
    render(
      <>
        <button type="button">Opener</button>
        <Sheets />
      </>,
    );
    const opener = screen.getByRole("button", { name: "Opener" });
    opener.focus();

    act(() => {
      openSheet((close) => (
        <>
          <button type="button">Delete</button>
          <button type="button" data-autofocus onClick={close}>
            Keep it
          </button>
        </>
      ));
    });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Keep it" }),
    );

    await userEvent.setup().click(screen.getByRole("button", { name: "Keep it" }));
    expect(document.activeElement).toBe(opener);

    // A marked control that cannot take focus falls back to the first one.
    act(() => {
      openSheet(() => (
        <>
          <button type="button">First</button>
          <button type="button" data-autofocus disabled>
            Busy
          </button>
        </>
      ));
    });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "First" }));
  });

  it("opens once and stays open while Enter is held on the trigger", async () => {
    const onOpen = vi.fn();
    const onDelete = vi.fn();
    render(
      <>
        <button
          type="button"
          onClick={() => {
            onOpen();
            openSheet((close) => (
              <>
                <h3>Delete this?</h3>
                <button type="button" onClick={onDelete}>
                  Delete
                </button>
                <button type="button" data-autofocus onClick={close}>
                  Keep it
                </button>
              </>
            ));
          }}
        >
          Delete
        </button>
        <Sheets />
      </>,
    );
    screen.getByRole("button", { name: "Delete" }).focus();

    await userEvent.setup().keyboard("{Enter>15/}");

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Delete this?" })).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Keep it" }),
    );
  });

  it("leaves focus where a child's autoFocus put it, and still returns it to the opener", async () => {
    render(
      <>
        <button type="button">Opener</button>
        <Sheets />
      </>,
    );
    const opener = screen.getByRole("button", { name: "Opener" });
    opener.focus();

    act(() => {
      openSheet((close) => (
        <>
          <button type="button" onClick={close}>
            Close
          </button>
          <input aria-label="Search" autoFocus />
        </>
      ));
    });
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Search" }),
    );

    await userEvent.setup().click(screen.getByRole("button", { name: "Close" }));
    expect(document.activeElement).toBe(opener);
  });

  it("renders a centred dialog without the grab handle", () => {
    render(<Sheets />);
    act(() => {
      openSheet(() => <p>Sure?</p>, { kind: "center" });
    });
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("data-kind")).toBe("center");
    expect(screen.queryByTestId("sheet-grab")).toBeNull();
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
    fireEvent.touchMove(sheet, { touches: [{ clientY: 175 }] });
    expect(sheet.style.transform).toBe("translateY(75px)");
    fireEvent.touchCancel(sheet);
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
    expect(region.getAttribute("data-shown")).toBe("false");

    act(() => toast("Saved"));
    expect(region.textContent).toBe("Saved");
    expect(region.getAttribute("data-shown")).toBe("true");

    // A second plain message replaces the first and restarts the clock.
    act(() => {
      vi.advanceTimersByTime(toastDurationMs("Saved") - 100);
      toast("Saved again");
    });
    expect(region.textContent).toBe("Saved again");

    act(() => {
      vi.advanceTimersByTime(toastDurationMs("Saved again"));
    });
    expect(region.textContent).toBe("");
    expect(region.getAttribute("data-shown")).toBe("false");
  });
});
