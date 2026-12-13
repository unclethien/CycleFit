import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openConfirm } from "@/features/ui/confirm-sheet";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";

/**
 * The yes/no sheet. Every caller gets the same look unless it asks otherwise:
 * the confirm answer filled and first, red when the act destroys something,
 * and "keep" focused. A question asked because the input is probably wrong
 * asks for the other order, so the filled answer is the one that goes back.
 */

beforeEach(() => resetUi());
afterEach(() => resetUi());

function ask(options: { danger?: boolean; primary?: "confirm" | "cancel" } = {}) {
  render(<Sheets />);
  act(() => {
    openConfirm({
      title: "Sure?",
      body: "Body",
      confirmLabel: "Yes",
      cancelLabel: "No",
      testId: "q",
      onConfirm: () => undefined,
      ...options,
    });
  });
  const sheet = screen.getByTestId("q");
  const confirm = screen.getByTestId("q-confirm");
  const cancel = screen.getByTestId("q-cancel");
  const order = [...sheet.querySelectorAll<HTMLElement>("button")];
  return {
    confirm,
    cancel,
    confirmFirst: order.indexOf(confirm) < order.indexOf(cancel),
  };
}

describe("openConfirm", () => {
  it("fills the confirm answer and puts it first by default, and focuses keep", async () => {
    const { confirm, cancel, confirmFirst } = ask();

    expect(confirm.getAttribute("data-variant")).toBe("primary");
    expect(cancel.getAttribute("data-variant")).toBe("ghost");
    expect(confirmFirst).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(cancel));
  });

  it("draws a destructive confirm in red, otherwise the same", () => {
    const { confirm, cancel, confirmFirst } = ask({ danger: true });

    expect(confirm.getAttribute("data-variant")).toBe("danger");
    expect(cancel.getAttribute("data-variant")).toBe("ghost");
    expect(confirmFirst).toBe(true);
  });

  it("fills going back and puts it first when asked to, with confirm as the secondary answer", async () => {
    const { confirm, cancel, confirmFirst } = ask({ primary: "cancel", danger: true });

    expect(cancel.getAttribute("data-variant")).toBe("primary");
    expect(confirm.getAttribute("data-variant")).toBe("plain");
    expect(confirmFirst).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(cancel));
  });
});
