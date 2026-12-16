import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Media, Thumb, mediaUrl } from "@/components/nx";

/**
 * The exercise animation and its thumbnail.
 *
 * Four things are worth pinning and the rest is CSS. That a paused animation
 * really swaps to the still — the only way to stop motion next to a set you are
 * about to perform. That the logger opens it compact, and that a size chosen
 * there survives a remount, because the whole point of putting it in
 * `localStorage` is that a workout scrolls through many exercises and the
 * choice is made once. That a file which does not arrive becomes one line with
 * a retry rather than an empty square. And that an exercise with no media
 * renders nothing rather than a broken image, which is the case for 3,195 of
 * the 3,240 exercises in the catalog.
 */

const GIF = "exercises/018f9c3a-0000-7000-8000-000000000001/7455efa-0001-abc.gif";
const IMAGE = "exercises/018f9c3a-0000-7000-8000-000000000001/7455efa-0001-abc.jpg";

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  window.localStorage.clear();
});

function animation(): HTMLImageElement {
  return screen.getByRole("img", { name: "Barbell Bench Press" });
}

describe("mediaUrl", () => {
  it("keeps the separators and encodes the parts between them", () => {
    // Encoding the whole path would produce %2F, which the route refuses: it
    // would arrive as one segment containing slashes.
    expect(mediaUrl(GIF)).toBe(`/media/${GIF}`);
    expect(mediaUrl("exercises/a b/c+d.gif")).toBe("/media/exercises/a%20b/c%2Bd.gif");
  });
});

describe("Media", () => {
  it("plays the animation and swaps to the still when tapped", async () => {
    const user = userEvent.setup();
    render(<Media gifPath={GIF} imagePath={IMAGE} alt="Barbell Bench Press" />);

    expect(animation().getAttribute("src")).toBe(`/media/${GIF}`);

    await user.click(screen.getByRole("button", { name: "Pause Barbell Bench Press" }));

    expect(animation().getAttribute("src")).toBe(`/media/${IMAGE}`);
    expect(screen.getByText("Play")).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Play Barbell Bench Press" }));

    expect(animation().getAttribute("src")).toBe(`/media/${GIF}`);
  });

  it("pauses onto the animation's own first frame when there is no still", async () => {
    const user = userEvent.setup();
    render(<Media gifPath={GIF} imagePath={null} alt="Barbell Bench Press" />);

    await user.click(screen.getByRole("button", { name: /Pause/ }));

    // The GIF stops looping either way; only which frame shows differs, and a
    // missing still must not blank the picture.
    expect(animation().getAttribute("src")).toBe(`/media/${GIF}`);
  });

  it("renders nothing at all without an animation", () => {
    const { container } = render(
      <Media gifPath={null} imagePath={IMAGE} alt="Macebell 360" />,
    );

    // Callers do not have to ask first, which is what lets the detail route put
    // this above the muscles unconditionally.
    expect(container.innerHTML).toBe("");
  });

  it("offers no size control unless it is asked for, and keeps the full size", () => {
    render(
      <Media gifPath={GIF} imagePath={IMAGE} alt="Barbell Bench Press" testId="m" />,
    );

    expect(screen.queryByRole("button", { name: "Minimize" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Expand" })).toBeNull();
    // The library and the exercise page are where someone came to look.
    expect(screen.getByTestId("m").dataset.size).toBe("full");
  });

  it("opens compact in the logger before any size is chosen, and stores nothing for it", () => {
    render(
      <Media
        gifPath={GIF}
        imagePath={IMAGE}
        alt="Barbell Bench Press"
        minimizable
        testId="m"
      />,
    );

    expect(screen.getByTestId("m").dataset.size).toBe("mini");
    expect(screen.getByRole("button", { name: "Expand" })).toBeDefined();
    // The hint goes with the space: at 64px there is no room for a caption.
    expect(screen.queryByText("Pause")).toBeNull();
    expect(window.localStorage.getItem("cyclefit.gifSize")).toBeNull();
  });

  it("remembers an expanded and a minimized size across a remount", async () => {
    const user = userEvent.setup();
    const view = render(
      <Media gifPath={GIF} imagePath={IMAGE} alt="Barbell Bench Press" minimizable />,
    );

    await user.click(screen.getByRole("button", { name: "Expand" }));

    expect(window.localStorage.getItem("cyclefit.gifSize")).toBe("full");
    expect(screen.getByText("Pause")).toBeDefined();

    view.unmount();
    const again = render(
      <Media gifPath={GIF} imagePath={IMAGE} alt="Barbell Bench Press" minimizable />,
    );

    // A workout scrolls through many exercises. Asking for a size once has to
    // mean it, or the control is worse than not having one.
    await user.click(screen.getByRole("button", { name: "Minimize" }));
    expect(window.localStorage.getItem("cyclefit.gifSize")).toBe("mini");

    again.unmount();
    render(
      <Media gifPath={GIF} imagePath={IMAGE} alt="Barbell Bench Press" minimizable />,
    );

    expect(screen.getByRole("button", { name: "Expand" })).toBeDefined();
  });

  it("is named from the action it shows, with no pressed state beside it", async () => {
    const user = userEvent.setup();
    render(<Media gifPath={GIF} imagePath={IMAGE} alt="Barbell Bench Press" />);

    const button = screen.getByRole("button", { name: "Pause Barbell Bench Press" });
    const visible = button.querySelector(".nx-media-hint")!.textContent!;
    expect(visible).toBe("Pause");
    expect(button.getAttribute("aria-label")!.startsWith(visible)).toBe(true);
    expect(button.hasAttribute("aria-pressed")).toBe(false);

    await user.click(button);

    const paused = screen.getByRole("button", { name: "Play Barbell Bench Press" });
    expect(paused.querySelector(".nx-media-hint")!.textContent).toBe("Play");
    expect(paused.hasAttribute("aria-pressed")).toBe(false);
  });

  it("replaces a file that did not arrive with one line that retries on a tap", async () => {
    const user = userEvent.setup();
    render(
      <Media
        gifPath={GIF}
        imagePath={IMAGE}
        alt="Barbell Bench Press"
        minimizable
        testId="m"
      />,
    );

    const first = animation();
    fireEvent.error(first);

    // No square, no play control and no size control for a picture that is
    // not there: one line, and the way to ask again.
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByRole("button", { name: /Pause|Play|Expand/ })).toBeNull();
    const line = screen.getByTestId("m-failed");
    expect(line.textContent).toBe("Demo unavailable.Retry");

    await user.click(screen.getByRole("button", { name: "Retry" }));

    // A new element, so the browser asks for the file again.
    const second = animation();
    expect(second).not.toBe(first);
    expect(second.getAttribute("src")).toBe(`/media/${GIF}`);
    expect(screen.queryByTestId("m-failed")).toBeNull();

    // Still unavailable: the line comes back, and nothing retries by itself.
    fireEvent.error(second);
    expect(screen.getByTestId("m-failed")).toBeDefined();
  });

  it("keeps focus on the demo through a retry, and says once when it fails again", async () => {
    const user = userEvent.setup();
    render(
      <Media
        gifPath={GIF}
        imagePath={IMAGE}
        alt="Barbell Bench Press"
        minimizable
        testId="m"
      />,
    );

    // Mounted and silent before anything goes wrong, so a later change of its
    // text is announced rather than missed.
    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent).toBe("");

    fireEvent.error(animation());
    // The first failure is the visible line; nobody asked, so focus stays put
    // and nothing is said.
    expect(document.activeElement).toBe(document.body);
    expect(screen.getByRole("status").textContent).toBe("");

    await user.click(screen.getByRole("button", { name: "Retry" }));
    // While the file is asked for again, focus rests on the demo's own control.
    const play = screen.getByRole("button", { name: "Pause Barbell Bench Press" });
    expect(document.activeElement).toBe(play);

    fireEvent.error(animation());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("Demo still unavailable.");

    // Asked again and arrived: focus is on the control that pauses it, and the
    // failure is no longer what the region says.
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(status.textContent).toBe("");
    fireEvent.load(animation());
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Pause Barbell Bench Press" }),
    );
  });

  it("leaves focus where the lifter took it when a retry fails after they moved on", async () => {
    const user = userEvent.setup();
    render(
      <>
        <input aria-label="Reps" />
        <Media gifPath={GIF} imagePath={IMAGE} alt="Barbell Bench Press" testId="m" />
      </>,
    );

    fireEvent.error(animation());
    await user.click(screen.getByRole("button", { name: "Retry" }));
    // The request hangs; the lifter goes back to typing a set.
    const reps = screen.getByRole("textbox", { name: "Reps" });
    reps.focus();
    fireEvent.error(animation());

    // Said, but the field keeps focus: pulling it to Retry would close the
    // number pad and scroll the page back to the demo.
    expect(screen.getByTestId("m-failed")).toBeDefined();
    expect(screen.getByRole("status").textContent).toBe("Demo still unavailable.");
    expect(document.activeElement).toBe(reps);

    // And a failure after that one is nobody's retry.
    await user.click(screen.getByRole("button", { name: "Retry" }));
    fireEvent.load(animation());
    reps.focus();
    await user.click(screen.getByRole("button", { name: "Pause Barbell Bench Press" }));
    reps.focus();
    fireEvent.error(animation());
    expect(document.activeElement).toBe(reps);
  });

  it("moves no focus when a file fails that nobody retried", async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button">Elsewhere</button>
        <Media gifPath={GIF} imagePath={IMAGE} alt="Barbell Bench Press" testId="m" />
      </>,
    );

    await user.click(screen.getByRole("button", { name: "Pause Barbell Bench Press" }));
    // The still frame loads; the lifter moves on to something else.
    fireEvent.load(animation());
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();

    await user.click(screen.getByRole("button", { name: "Play Barbell Bench Press" }));
    elsewhere.focus();
    fireEvent.error(animation());

    expect(screen.getByTestId("m-failed")).toBeDefined();
    expect(document.activeElement).toBe(elsewhere);
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("falls back to the animation when the still a pause asks for does not arrive", async () => {
    const user = userEvent.setup();
    render(
      <Media gifPath={GIF} imagePath={IMAGE} alt="Barbell Bench Press" testId="m" />,
    );

    fireEvent.load(animation());
    await user.click(screen.getByRole("button", { name: "Pause Barbell Bench Press" }));
    expect(animation().getAttribute("src")).toBe(`/media/${IMAGE}`);

    fireEvent.error(animation());

    // The animation itself is there, so it stands in for the still exactly as
    // it does for an exercise that has none, and the control still works.
    expect(screen.queryByTestId("m-failed")).toBeNull();
    expect(animation().getAttribute("src")).toBe(`/media/${GIF}`);
    await user.click(screen.getByRole("button", { name: "Play Barbell Bench Press" }));
    expect(animation().getAttribute("src")).toBe(`/media/${GIF}`);
    expect(
      screen.getByRole("button", { name: "Pause Barbell Bench Press" }),
    ).toBeDefined();
  });

  it("carries the size the stylesheet sizes on", async () => {
    const user = userEvent.setup();
    render(
      <Media
        gifPath={GIF}
        imagePath={IMAGE}
        alt="Barbell Bench Press"
        compact
        minimizable
        testId="card-media"
      />,
    );

    const wrapper = screen.getByTestId("card-media");
    expect(wrapper.dataset.compact).toBe("true");
    expect(wrapper.dataset.size).toBe("mini");

    await user.click(screen.getByRole("button", { name: "Expand" }));

    expect(wrapper.dataset.compact).toBe("true");
    expect(wrapper.dataset.size).toBe("full");
  });

  it("keeps working when localStorage is unavailable", async () => {
    const user = userEvent.setup();
    const storage = window.localStorage;

    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new Error("blocked");
      },
    });

    try {
      render(
        <Media gifPath={GIF} imagePath={IMAGE} alt="Barbell Bench Press" minimizable />,
      );

      // Private browsing blocks storage outright, and the control must still
      // do something: an in-memory fallback keeps it working for the session,
      // and only forgets on the next launch. Asserted as a flip rather than an
      // absolute, because that fallback is module state this file has already
      // written to.
      const before = screen.getByRole("button", { name: /Minimize|Expand/ });
      const wasMini = before.textContent === "Expand";

      await user.click(before);

      expect(
        screen.getByRole("button", { name: wasMini ? "Minimize" : "Expand" }),
      ).toBeDefined();
    } finally {
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        value: storage,
      });
    }
  });
});

describe("Thumb", () => {
  it("shows the still for an exercise that has one", () => {
    const { container } = render(<Thumb imagePath={IMAGE} />);
    const image = container.querySelector("img");

    expect(image?.getAttribute("src")).toBe(`/media/${IMAGE}`);
    // Empty alt, not the exercise name: the row's own text already names it,
    // and a screen reader repeating it is noise.
    expect(image?.getAttribute("alt")).toBe("");
    expect(image?.getAttribute("loading")).toBe("lazy");
  });

  it("draws nothing for the 3,195 exercises that have no still", () => {
    const { container } = render(<Thumb imagePath={null} />);

    expect(container.firstChild).toBeNull();
  });
});
