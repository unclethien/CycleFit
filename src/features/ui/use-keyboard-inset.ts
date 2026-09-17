import { useSyncExternalStore } from "react";

/**
 * How much of the window's bottom edge the on-screen keyboard is covering.
 *
 * iOS does not shrink the layout viewport when the keyboard comes up, so a
 * `position: fixed` element anchored to the bottom ends up behind it. The
 * visual viewport is the one thing that does notice: its height is what is left
 * on screen, and `offsetTop` is how far the page has been panned up to keep the
 * caret in view. Whatever the window has that the visual viewport does not is
 * the keyboard, so the overlap is a length a stylesheet can subtract.
 *
 * Read defensively. `window.visualViewport` is absent in jsdom and on older
 * desktop engines, and the honest answer there is that nothing is covered —
 * which is also the Android and desktop answer, where the keyboard resizes the
 * layout viewport and the overlap really is zero.
 *
 * Whole pixels only: the viewport fires `scroll` on every frame of a momentum
 * scroll, and a fractional height would hand React a new snapshot each time.
 */
export function useKeyboardInset(): number {
  return useSyncExternalStore(subscribe, readOverlap, noOverlap);
}

function subscribe(listener: () => void): () => void {
  const viewport = window.visualViewport ?? null;
  if (viewport === null) return () => {};

  // `scroll` as well as `resize`: panning the visual viewport moves the window
  // relative to it without changing its height.
  viewport.addEventListener("resize", listener);
  viewport.addEventListener("scroll", listener);

  return () => {
    viewport.removeEventListener("resize", listener);
    viewport.removeEventListener("scroll", listener);
  };
}

function readOverlap(): number {
  const viewport = window.visualViewport ?? null;
  if (viewport === null) return 0;

  const covered = window.innerHeight - (viewport.height + viewport.offsetTop);
  return Math.max(0, Math.round(covered));
}

/** The server has no viewport at all, and nothing is covered before paint. */
function noOverlap(): number {
  return 0;
}
