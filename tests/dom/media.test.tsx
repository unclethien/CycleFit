import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Media, Thumb, mediaUrl } from "@/components/media";

/**
 * The exercise animation and its thumbnail.
 *
 * Three things are worth pinning and the rest is CSS. That a paused animation
 * really swaps to the still — the only way to stop motion next to a set you are
 * about to perform. That the size choice survives a remount, because the whole
 * point of putting it in `localStorage` is that a workout scrolls through many
 * exercises and the choice is made once. And that an exercise with no media
 * renders the placeholder rather than a broken image, which is the case for
 * 3,195 of the 3,240 exercises in the catalog.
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
    expect(screen.getByText("tap to play")).toBeDefined();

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

  it("offers no size control unless it is asked for", () => {
    render(<Media gifPath={GIF} imagePath={IMAGE} alt="Barbell Bench Press" />);

    expect(screen.queryByRole("button", { name: "Minimize" })).toBeNull();
  });

  it("remembers the chosen size across a remount", async () => {
    const user = userEvent.setup();
    const view = render(
      <Media gifPath={GIF} imagePath={IMAGE} alt="Barbell Bench Press" minimizable />,
    );

    await user.click(screen.getByRole("button", { name: "Minimize" }));

    expect(window.localStorage.getItem("cyclefit.gifSize")).toBe("mini");
    // The hint goes with the space: at 84px there is no room for a caption.
    expect(screen.queryByText("tap to pause")).toBeNull();

    view.unmount();
    render(
      <Media gifPath={GIF} imagePath={IMAGE} alt="Barbell Bench Press" minimizable />,
    );

    // A workout scrolls through many exercises. Asking for a small animation
    // once has to mean it, or the control is worse than not having one.
    expect(screen.getByRole("button", { name: "Expand" })).toBeDefined();
  });

  it("carries the size class the stylesheet sizes on", async () => {
    const user = userEvent.setup();
    const { container } = render(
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
    expect(wrapper.className).toBe("exmedia compact");

    await user.click(screen.getByRole("button", { name: "Minimize" }));

    expect(container.querySelector(".exmedia")?.className).toBe("exmedia compact mini");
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

  it("shows the placeholder glyph for the 3,195 exercises that have none", () => {
    const { container } = render(<Thumb imagePath={null} />);

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".thumb.thumb-x")?.getAttribute("aria-hidden")).toBe(
      "true",
    );
  });
});
