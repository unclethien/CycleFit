import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { RestCueRow } from "@/features/settings/rest-cue-row";
import {
  resetRestCue,
  restCueEnabled,
  setRestCueEnabled,
} from "@/lib/workouts/rest-cue";

/**
 * The rest-over sound setting is the phone's own, so it reads from and writes to
 * this device's storage and never to the profile.
 */

beforeEach(() => {
  window.localStorage.clear();
  resetRestCue();
});

afterEach(() => {
  cleanup();
});

describe("the rest-over sound setting", () => {
  it("says the silent switch mutes it on an iPhone", () => {
    render(<RestCueRow />);

    expect(document.body.textContent).toMatch(/silent switch mutes the sound/i);
  });

  it("reads as on for a device that was never asked", async () => {
    render(<RestCueRow />);

    expect(
      (await screen.findByTestId("preferences-rest-cue")).getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("remembers turning it off on this device", async () => {
    render(<RestCueRow />);

    await userEvent.click(await screen.findByTestId("preferences-rest-cue"));

    await waitFor(() =>
      expect(
        screen.getByTestId("preferences-rest-cue").getAttribute("aria-checked"),
      ).toBe("false"),
    );
    expect(restCueEnabled()).toBe(false);
  });

  it("reads a choice made earlier", async () => {
    setRestCueEnabled(false);

    render(<RestCueRow />);

    await waitFor(() =>
      expect(
        screen.getByTestId("preferences-rest-cue").getAttribute("aria-checked"),
      ).toBe("false"),
    );
  });

  it("turns back on from a tap", async () => {
    setRestCueEnabled(false);
    render(<RestCueRow />);

    await waitFor(() =>
      expect(
        screen.getByTestId("preferences-rest-cue").getAttribute("aria-checked"),
      ).toBe("false"),
    );
    await userEvent.click(screen.getByTestId("preferences-rest-cue"));

    await waitFor(() => expect(restCueEnabled()).toBe(true));
  });
});
