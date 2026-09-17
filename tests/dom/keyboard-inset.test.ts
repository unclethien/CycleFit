import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useKeyboardInset } from "@/features/ui/use-keyboard-inset";

/**
 * The keyboard as a length.
 *
 * jsdom has no visual viewport, which is the same situation as a desktop engine
 * that never implemented one — so the hook is exercised against a stub that can
 * be shrunk and grown, and once with nothing there at all. What is worth
 * pinning: the overlap is what the window has and the visual viewport does not,
 * it follows a resize, and an absent viewport costs nothing — no listener, and
 * a constant zero the stylesheet can fall back through.
 */

type Viewport = EventTarget & { height: number; offsetTop: number };

function stubViewport({
  height,
  offsetTop = 0,
  innerHeight = 800,
}: {
  height: number;
  offsetTop?: number;
  innerHeight?: number;
}): Viewport {
  const target = new EventTarget() as Viewport;
  target.height = height;
  target.offsetTop = offsetTop;
  vi.stubGlobal("innerHeight", innerHeight);
  Object.defineProperty(window, "visualViewport", {
    configurable: true,
    value: target,
  });
  return target;
}

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, "visualViewport");
});

describe("useKeyboardInset", () => {
  it("reports what the window has and the visual viewport does not", () => {
    stubViewport({ height: 400, offsetTop: 0, innerHeight: 800 });

    const { result } = renderHook(() => useKeyboardInset());

    expect(result.current).toBe(400);
  });

  it("follows the viewport as the keyboard opens and closes", () => {
    const viewport = stubViewport({ height: 800, innerHeight: 800 });

    const { result } = renderHook(() => useKeyboardInset());
    expect(result.current).toBe(0);

    act(() => {
      viewport.height = 460.4;
      viewport.dispatchEvent(new Event("resize"));
    });
    // Whole pixels, so a fractional height does not re-render on every frame.
    expect(result.current).toBe(340);

    act(() => {
      viewport.height = 800;
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(result.current).toBe(0);
  });

  it("counts a panned viewport as covered, and never reports less than nothing", () => {
    const viewport = stubViewport({ height: 500, offsetTop: 150, innerHeight: 800 });

    const { result } = renderHook(() => useKeyboardInset());
    expect(result.current).toBe(150);

    // A viewport taller than the window — pinch-zoomed out — is not a keyboard.
    act(() => {
      viewport.height = 900;
      viewport.offsetTop = 0;
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(result.current).toBe(0);
  });

  it("costs nothing where there is no visual viewport", () => {
    // Every listener anyone registers while the hook renders, so "none" can be
    // said about the hook rather than about one object it might have used.
    const registered: { target: unknown; type: string }[] = [];
    const addEventListener = EventTarget.prototype.addEventListener;
    const listen = vi
      .spyOn(EventTarget.prototype, "addEventListener")
      .mockImplementation(function (
        this: EventTarget,
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: boolean | AddEventListenerOptions,
      ) {
        registered.push({ target: this, type });
        addEventListener.call(this, type, listener, options);
      });

    const { result } = renderHook(() => useKeyboardInset());

    expect(window.visualViewport).toBeUndefined();
    expect(result.current).toBe(0);
    // React's own event delegation lands on its container element. Anything
    // registered on something that is not an element could only be the hook,
    // and with no viewport there is nothing for it to listen to.
    expect(registered.filter((call) => !(call.target instanceof Element))).toEqual([]);
    listen.mockRestore();
  });
});
