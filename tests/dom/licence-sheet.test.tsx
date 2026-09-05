import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openLicenceSheet } from "@/features/settings/licence-sheet";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";

/**
 * The licence sheet is the one place the app itself, rather than the
 * repository, says where it came from. What matters is that the notice reaches
 * the screen unchanged: no markdown rendering, no trimming, no summary.
 */

const NOTICE = "# Notice\n\nCycleFit is derived from openGym.\n\n  indented line\n";

beforeEach(() => {
  resetUi();
});

afterEach(() => {
  cleanup();
});

describe("licence sheet", () => {
  it("shows the notice verbatim and closes on its own button", async () => {
    const user = userEvent.setup();
    render(<Sheets />);

    openLicenceSheet(NOTICE);

    const text = await screen.findByTestId("licence-text");
    expect(text.textContent).toBe(NOTICE);
    expect(text.tagName).toBe("PRE");

    await user.click(screen.getByTestId("close-licence"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
