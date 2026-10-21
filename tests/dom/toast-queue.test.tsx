import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  TOAST_ACTION_FLOOR_MS,
  TOAST_FLOOR_MS,
  TOAST_MAX_MS,
  TOAST_RESUME_MS,
  TOAST_WORD_MS,
  dismissActionToast,
  dismissToastKey,
  dismissToastKeyPrefix,
  resetUi,
  toast,
  toastDurationMs,
  type ToastAction,
} from "@/features/ui/sheet-store";
import { Toast } from "@/features/ui/toast";

/**
 * A line carrying Undo is never replaced by a plain line: it goes up at once
 * and the plain line waits (a plain line does replace another plain line); the
 * clock stops while the toast is held and the time on screen grows with what
 * there is to read.
 */

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  resetUi();
  vi.useRealTimers();
});

function region(): HTMLElement {
  return screen.getByRole("status");
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

const undo = (label = "Undo", key?: string): ToastAction => ({
  label,
  run: vi.fn(),
  ...(key === undefined ? {} : { key }),
});

describe("toast duration", () => {
  it("is a floor plus reading time per word, longer for a toast with a button", () => {
    expect(toastDurationMs("Saved")).toBe(TOAST_FLOOR_MS + TOAST_WORD_MS);
    expect(toastDurationMs("New PR: Bench Press · 100 kg")).toBe(
      TOAST_FLOOR_MS + 7 * TOAST_WORD_MS,
    );
    // The button's own label is read too.
    expect(toastDurationMs("Set unticked", undo("Tick again"))).toBe(
      TOAST_ACTION_FLOOR_MS + 4 * TOAST_WORD_MS,
    );
    expect(toastDurationMs("Saved", undo())).toBeGreaterThan(toastDurationMs("Saved"));
  });

  it("caps a very long line", () => {
    expect(toastDurationMs("word ".repeat(200))).toBe(TOAST_MAX_MS);
  });

  it("keeps a longer line up longer on screen", () => {
    render(<Toast />);
    act(() => toast("Saved"));
    advance(toastDurationMs("Saved") - 1);
    expect(region().textContent).toBe("Saved");
    advance(1);
    expect(region().textContent).toBe("");

    const long = "Your plan was rewritten and the old days were kept for reference";
    act(() => toast(long));
    advance(toastDurationMs("Saved") + 1000);
    expect(region().textContent).toBe(long);
    advance(toastDurationMs(long));
    expect(region().textContent).toBe("");
  });
});

describe("toast queue", () => {
  it("keeps an Undo toast up when a plain line arrives, then shows the line", () => {
    render(<Toast />);
    act(() => toast("Set unticked", undo("Tick again")));
    act(() => toast("New PR: Bench · 100 kg"));

    expect(region().textContent).toBe("Set unticked" + "Tick again");
    expect(screen.getByTestId("toast-action")).toBeTruthy();

    advance(toastDurationMs("Set unticked", undo("Tick again")));
    expect(region().textContent).toBe("New PR: Bench · 100 kg");
    expect(screen.queryByTestId("toast-action")).toBeNull();

    advance(toastDurationMs("New PR: Bench · 100 kg"));
    expect(region().textContent).toBe("");
    expect(region().getAttribute("data-shown")).toBe("false");
  });

  it("puts an Undo toast ahead of a plain line and brings the line back after it", () => {
    render(<Toast />);
    act(() => toast("New PR: Bench · 100 kg"));
    advance(500);
    act(() => toast("Set removed.", undo()));

    expect(region().textContent).toBe("Set removed." + "Undo");

    advance(toastDurationMs("Set removed.", undo()));
    expect(region().textContent).toBe("New PR: Bench · 100 kg");
    // It comes back with the time it had left, not a fresh lifetime.
    advance(toastDurationMs("New PR: Bench · 100 kg") - 500 - 1);
    expect(region().textContent).toBe("New PR: Bench · 100 kg");
    advance(1);
    expect(region().textContent).toBe("");
  });

  it("drops a plain line that had under 1.5 s left when an Undo pushed it aside", () => {
    render(<Toast />);
    const line = "New PR: Bench · 100 kg";
    act(() => toast(line));
    advance(toastDurationMs(line) - 1000);
    act(() => toast("Set removed.", undo()));

    advance(toastDurationMs("Set removed.", undo()));
    expect(region().textContent).toBe("");
  });

  it("tops a pushed-aside Undo up so there is time to reach it again", () => {
    render(<Toast />);
    const first = undo("Undo", "set-remove:a");
    act(() => toast("Set removed.", first));
    advance(toastDurationMs("Set removed.", first) - 300);
    act(() => toast("Group removed.", undo("Undo", "set-remove:b")));

    advance(toastDurationMs("Group removed.", undo()));
    expect(region().textContent).toBe("Set removed." + "Undo");
    advance(TOAST_RESUME_MS - 1);
    expect(region().textContent).toBe("Set removed." + "Undo");
    advance(1);
    expect(region().textContent).toBe("");
  });

  it("drops the oldest Undo, not the newest waiting one, past the queue size", () => {
    render(<Toast />);
    const undos = Array.from({ length: 6 }, (_, index) =>
      undo("Undo", `set-remove:${index}`),
    );
    for (const entry of undos) act(() => toast("Set removed.", entry));

    for (let taps = 0; taps < 5; taps += 1) {
      act(() => screen.getByTestId("toast-action").click());
    }
    expect(region().textContent).toBe("");
    expect(undos.map((entry) => vi.mocked(entry.run).mock.calls.length)).toEqual([
      0, 1, 1, 1, 1, 1,
    ]);
  });

  it("keeps a newcomer Undo ahead of the plain line waiting behind a held one", () => {
    render(<Toast />);
    act(() => toast("Set removed.", undo()));
    act(() => toast("New PR: Bench · 100 kg"));
    act(() => {
      fireEvent.touchStart(region());
    });
    act(() => toast("Group removed.", undo()));
    act(() => {
      fireEvent.touchEnd(region());
    });
    expect(region().textContent).toBe("Set removed." + "Undo");

    act(() => screen.getByTestId("toast-action").click());
    expect(region().textContent).toBe("Group removed." + "Undo");
    act(() => screen.getByTestId("toast-action").click());
    expect(region().textContent).toBe("New PR: Bench · 100 kg");
  });

  it("keeps two different Undo toasts: the newer first, the older after it", () => {
    render(<Toast />);
    const first = undo("Tick again", "set-untick:a");
    const second = undo("Tick again", "set-untick:b");
    act(() => toast("Set unticked", first));
    act(() => toast("Set unticked", second));

    act(() => screen.getByTestId("toast-action").click());
    expect(second.run).toHaveBeenCalledTimes(1);
    expect(first.run).not.toHaveBeenCalled();

    // The older change can still be taken back.
    expect(screen.getByTestId("toast-action")).toBeTruthy();
    act(() => screen.getByTestId("toast-action").click());
    expect(first.run).toHaveBeenCalledTimes(1);
    expect(region().textContent).toBe("");
  });

  it("replaces an older Undo for the same thing", () => {
    render(<Toast />);
    const first = undo("Tick again", "set-untick:a");
    const second = undo("Tick again", "set-untick:a");
    act(() => toast("Set unticked", first));
    act(() => toast("Set unticked", second));

    act(() => screen.getByTestId("toast-action").click());
    expect(second.run).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("toast-action")).toBeNull();
    expect(first.run).not.toHaveBeenCalled();
  });

  it("drops an Undo whose change has been made another way", () => {
    render(<Toast />);
    const queued = undo("Tick again", "set-untick:a");
    act(() => toast("Set removed.", undo()));
    act(() => toast("Set unticked", queued));
    // The newer one is on screen; the older one waits.
    act(() => dismissToastKey("set-untick:a"));
    expect(region().textContent).toBe("Set removed." + "Undo");

    act(() => screen.getByTestId("toast-action").click());
    expect(region().textContent).toBe("");
    expect(queued.run).not.toHaveBeenCalled();
  });

  it("replaces a held Undo with a newer one for the same thing", () => {
    render(<Toast />);
    const first = undo("Tick again", "set-untick:a");
    const second = undo("Tick again", "set-untick:a");
    act(() => toast("Set unticked", first));
    act(() => {
      fireEvent.touchStart(region());
    });
    act(() => toast("Set unticked", second));

    act(() => screen.getByTestId("toast-action").click());
    expect(second.run).toHaveBeenCalledTimes(1);
    expect(first.run).not.toHaveBeenCalled();
  });

  it("drops every Undo whose key starts with a prefix", () => {
    render(<Toast />);
    const kept = undo("Tick again", "set-untick:a");
    act(() => toast("Set unticked", kept));
    act(() => toast("Set removed.", undo("Undo", "set-remove:log:1")));
    act(() => toast("Set removed.", undo("Undo", "set-remove:log:2")));

    act(() => dismissToastKeyPrefix("set-remove:log:"));
    expect(region().textContent).toBe("Set unticked" + "Tick again");
    act(() => screen.getByTestId("toast-action").click());
    expect(kept.run).toHaveBeenCalledTimes(1);
    expect(region().textContent).toBe("");
  });

  it("replaces a plain line with the next plain line", () => {
    render(<Toast />);
    act(() => toast("1 change could not be saved"));
    act(() => toast("Discarded this workout."));
    expect(region().textContent).toBe("Discarded this workout.");
    advance(toastDurationMs("Discarded this workout."));
    expect(region().textContent).toBe("");
  });

  it("keeps only the newest plain line waiting behind an Undo toast", () => {
    render(<Toast />);
    act(() => toast("Set removed.", undo()));
    act(() => toast("New PR: Bench · 100 kg"));
    act(() => toast("Saved"));

    advance(toastDurationMs("Set removed.", undo()));
    expect(region().textContent).toBe("Saved");
    advance(toastDurationMs("Saved"));
    expect(region().textContent).toBe("");
  });

  it("says identical plain lines once", () => {
    render(<Toast />);
    act(() => toast("Saved"));
    advance(500);
    act(() => toast("Saved"));
    advance(toastDurationMs("Saved") - 500);
    expect(region().textContent).toBe("");
  });

  it("dismissActionToast takes away every Undo, shown and waiting, and keeps plain lines", () => {
    render(<Toast />);
    act(() => toast("Set removed.", undo()));
    act(() => toast("Saved"));
    act(() => toast("Group removed.", undo()));

    act(() => dismissActionToast());
    expect(region().textContent).toBe("Saved");
    advance(toastDurationMs("Saved"));
    expect(region().textContent).toBe("");
  });

  it("does not let a newcomer take a toast out from under a held finger", () => {
    render(<Toast />);
    const first = undo("Tick again", "set-untick:a");
    act(() => toast("Set unticked", first));
    act(() => {
      fireEvent.touchStart(region());
    });
    act(() => toast("Set unticked", undo("Tick again", "set-untick:b")));

    act(() => screen.getByTestId("toast-action").click());
    expect(first.run).toHaveBeenCalledTimes(1);
  });
});

describe("toast clock", () => {
  it("stops while the Undo button has focus and resumes when it lets go", () => {
    render(
      <>
        <button type="button">Elsewhere</button>
        <Toast />
      </>,
    );
    act(() => toast("Set unticked", undo("Tick again")));
    const full = toastDurationMs("Set unticked", undo("Tick again"));

    advance(full - 500);
    act(() => screen.getByTestId("toast-action").focus());

    // Far past the lifetime: still there.
    advance(full * 3);
    expect(screen.getByTestId("toast-action")).toBeTruthy();

    act(() => screen.getByRole("button", { name: "Elsewhere" }).focus());
    // The 500 ms that were left are topped up so there is time to reach it again.
    advance(TOAST_RESUME_MS - 1);
    expect(screen.getByTestId("toast-action")).toBeTruthy();
    advance(1);
    expect(region().textContent).toBe("");
  });

  it("stops while a pointer or a finger is on it", () => {
    render(<Toast />);
    act(() => toast("Group removed.", undo()));
    const full = toastDurationMs("Group removed.", undo());

    act(() => {
      fireEvent.pointerEnter(region());
    });
    advance(full * 2);
    expect(screen.getByTestId("toast-action")).toBeTruthy();

    act(() => {
      fireEvent.pointerLeave(region());
    });
    // What was left when it was held is what runs out, not a fresh lifetime.
    advance(full - 1);
    expect(screen.getByTestId("toast-action")).toBeTruthy();
    advance(1);
    expect(region().textContent).toBe("");

    act(() => toast("Group removed.", undo()));
    act(() => {
      fireEvent.touchStart(region());
    });
    advance(full * 2);
    expect(screen.getByTestId("toast-action")).toBeTruthy();
    act(() => {
      fireEvent.touchEnd(region());
    });
    advance(full);
    expect(region().textContent).toBe("");
  });

  it("stays held until every hold lets go", () => {
    render(<Toast />);
    act(() => toast("Set removed.", undo()));
    act(() => {
      fireEvent.pointerEnter(region());
      fireEvent.touchStart(region());
    });
    act(() => {
      fireEvent.pointerLeave(region());
    });
    advance(60_000);
    expect(screen.getByTestId("toast-action")).toBeTruthy();
    act(() => {
      fireEvent.touchEnd(region());
    });
    advance(toastDurationMs("Set removed.", undo()));
    expect(region().textContent).toBe("");
  });

  it("starts a line unheld when the one held before it is gone without a blur", () => {
    render(<Toast />);
    act(() => toast("Set removed.", undo("Undo", "set-remove:a")));
    act(() => toast("Group removed.", undo("Undo", "set-remove:b")));
    // The button that had focus unmounts as the older line takes its place.
    act(() => screen.getByTestId("toast-action").focus());
    act(() => screen.getByTestId("toast-action").click());
    expect(region().textContent).toBe("Set removed." + "Undo");

    act(() => {
      fireEvent.touchStart(region());
    });
    act(() => {
      fireEvent.touchEnd(region());
    });
    advance(toastDurationMs("Set removed.", undo()));
    expect(region().textContent).toBe("");
  });

  it("starts the next line unheld after the button is used", () => {
    render(<Toast />);
    act(() => toast("Set removed.", undo()));
    act(() => toast("Saved"));
    act(() => screen.getByTestId("toast-action").focus());
    act(() => screen.getByTestId("toast-action").click());

    expect(region().textContent).toBe("Saved");
    advance(toastDurationMs("Saved"));
    expect(region().textContent).toBe("");
  });
});

describe("toast live region", () => {
  it("is one atomic polite status whose lines are keyed, with the button inside", () => {
    render(<Toast />);
    expect(region().getAttribute("aria-live")).toBe("polite");
    expect(region().getAttribute("aria-atomic")).toBe("true");

    act(() => toast("Set removed.", undo()));
    const first = region().firstElementChild;
    expect(region().querySelectorAll("button")).toHaveLength(1);

    act(() => screen.getByTestId("toast-action").click());
    act(() => toast("Set removed.", undo()));
    // The same words again are a new node, so they are read again.
    expect(region().firstElementChild).not.toBe(first);
  });
});
