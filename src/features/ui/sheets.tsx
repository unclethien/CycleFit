"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, RefObject, TouchEvent as ReactTouchEvent } from "react";

import { closeSheet, useUiState, type SheetEntry } from "./sheet-store";

/**
 * The sheet stack's frames: a bottom sheet or a centred dialog for each entry
 * in the store, drawn in the Contribution log world.
 *
 * A frame owns everything a modal owes the reader regardless of what it holds:
 * the dialog role and its name, focus that moves in on open and back to the
 * opener on close, a Tab that cannot leave, Escape, the backdrop and (for a
 * bottom sheet) a downward swipe to dismiss, and the page behind held still.
 * A locked entry refuses every way out except its own buttons.
 */

const TABBABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

/** A body can name the control it wants focused first (a confirmation's Cancel). */
const PREFERRED = "[data-autofocus]";

/** Gestures that begin on these belong to the control under the finger. */
const OWN_GESTURE = "input[type=range], [data-nodrag]";

/** How far a sheet travels before letting go closes it. */
const SWIPE_CLOSE_PX = 90;

/** Long enough for the sheet to leave the screen before it unmounts. */
const SWIPE_EXIT_MS = 180;

function tabbables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(TABBABLE));
}

function firstFocus(root: HTMLElement): HTMLElement {
  const preferred = root.querySelector<HTMLElement>(PREFERRED);
  if (preferred && !preferred.matches(":disabled")) return preferred;
  return tabbables(root)[0] ?? root;
}

/**
 * Focus in on open, back out on close.
 *
 * The opener is whatever held focus when the frame first rendered: read
 * during render so a child's `autoFocus` cannot have moved it yet. A child
 * that took focus itself keeps it.
 */
function useFocusHandoff(frame: RefObject<HTMLDivElement | null>) {
  const [opener] = useState<Element | null>(() => document.activeElement);

  useEffect(() => {
    const node = frame.current;
    if (node && !node.contains(document.activeElement)) {
      firstFocus(node).focus({ preventScroll: true });
    }
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [frame, opener]);
}

/**
 * Names an untitled frame after the first heading inside it, and keeps doing
 * so as the body swaps content without the store hearing of it.
 */
function useHeadingName(frame: RefObject<HTMLDivElement | null>, titled: boolean) {
  const generatedId = useId();

  useEffect(() => {
    const node = frame.current;
    if (!node || titled) return;

    const name = () => {
      const heading = node.querySelector<HTMLElement>("h1, h2, h3, h4, h5, h6");
      if (!heading) {
        node.removeAttribute("aria-labelledby");
        return;
      }
      if (!heading.id) {
        // Move the generated id rather than leave two elements holding it.
        const stale = document.getElementById(generatedId);
        if (stale && node.contains(stale)) stale.removeAttribute("id");
        heading.id = generatedId;
      }
      node.setAttribute("aria-labelledby", heading.id);
    };

    name();
    const watcher = new MutationObserver(name);
    watcher.observe(node, { childList: true, subtree: true });
    return () => {
      watcher.disconnect();
      node.removeAttribute("aria-labelledby");
    };
  }, [frame, titled, generatedId]);
}

/**
 * Drag a bottom sheet down from its top edge to close it.
 *
 * The move listener is attached by hand because React's touch handlers are
 * passive, and a passive listener cannot stop the page from scrolling under
 * the finger.
 */
function useSwipeToClose(
  frame: RefObject<HTMLDivElement | null>,
  sheet: SheetEntry,
): {
  onTouchStart: (event: ReactTouchEvent) => void;
  onTouchEnd: (event: ReactTouchEvent<HTMLDivElement>) => void;
  onTouchCancel: (event: ReactTouchEvent<HTMLDivElement>) => void;
} {
  const gesture = useRef<{ from: number; travel: number } | null>(null);
  const locked = useRef(sheet.locked);
  useLayoutEffect(() => {
    locked.current = sheet.locked;
  }, [sheet.locked]);

  useEffect(() => {
    const node = frame.current;
    if (!node || sheet.kind !== "sheet") return;
    const onMove = (event: TouchEvent) => {
      const g = gesture.current;
      const finger = event.touches[0];
      if (!g || !finger) return;
      const travel = finger.clientY - g.from;
      if (travel <= 0 || node.scrollTop > 0) {
        g.travel = 0;
        return;
      }
      event.preventDefault();
      g.travel = travel;
      node.style.transition = "none";
      node.style.transform = `translateY(${travel}px)`;
    };
    node.addEventListener("touchmove", onMove, { passive: false });
    return () => node.removeEventListener("touchmove", onMove);
  }, [frame, sheet.kind]);

  const onTouchStart = (event: ReactTouchEvent) => {
    const node = frame.current;
    const finger = event.touches[0];
    const onControl =
      event.target instanceof Element && event.target.closest(OWN_GESTURE) !== null;
    // Only a sheet scrolled to its top can be pulled; otherwise the finger is scrolling it.
    gesture.current =
      node && finger && !onControl && node.scrollTop <= 0
        ? { from: finger.clientY, travel: 0 }
        : null;
  };

  const onTouchEnd = (event: ReactTouchEvent<HTMLDivElement>) => {
    const node = event.currentTarget;
    const g = gesture.current;
    gesture.current = null;
    if (!g) return;
    node.style.transition = "transform 180ms cubic-bezier(0.25, 1, 0.5, 1)";
    if (g.travel > SWIPE_CLOSE_PX && !locked.current) {
      node.style.transform = "translateY(110%)";
      setTimeout(() => closeSheet(sheet.id), SWIPE_EXIT_MS);
    } else {
      node.style.transform = "";
    }
  };

  const onTouchCancel = (event: ReactTouchEvent<HTMLDivElement>) => {
    const node = event.currentTarget;
    const g = gesture.current;
    gesture.current = null;
    if (!g) return;
    node.style.transition = "transform 180ms cubic-bezier(0.25, 1, 0.5, 1)";
    node.style.transform = "";
  };

  return { onTouchStart, onTouchEnd, onTouchCancel };
}

/**
 * Tab and Shift+Tab wrap inside the frame. A held Enter presses once: its
 * repeats would press the focused button again, close the sheet and reopen it
 * from the trigger underneath.
 */
function trapKeys(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key === "Enter") {
    if (event.repeat && !(event.target instanceof HTMLTextAreaElement)) {
      event.preventDefault();
    }
    return;
  }
  if (event.key !== "Tab") return;
  const stops = tabbables(event.currentTarget);
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (!first || !last) {
    event.preventDefault();
    return;
  }
  const active = document.activeElement;
  const outsideOrFrame =
    active === event.currentTarget ||
    !(active instanceof Node) ||
    !event.currentTarget.contains(active);
  if (outsideOrFrame || (event.shiftKey ? active === first : active === last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

function Frame({ sheet, isTop }: { sheet: SheetEntry; isTop: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  useFocusHandoff(frame);
  useHeadingName(frame, sheet.title !== undefined);
  const swipe = useSwipeToClose(frame, sheet);

  const close = () => closeSheet(sheet.id);
  const isSheet = sheet.kind === "sheet";

  return (
    <div>
      <div
        className="nx-backdrop"
        data-testid="sheet-backdrop"
        onClick={() => {
          if (!sheet.locked) close();
        }}
      />
      <div
        ref={frame}
        className={isSheet ? "nx-sheet" : "nx-dialog"}
        data-kind={sheet.kind}
        role="dialog"
        aria-modal={isTop}
        aria-label={sheet.title}
        tabIndex={-1}
        onKeyDown={trapKeys}
        {...(isSheet ? swipe : {})}
      >
        {isSheet && <div className="nx-sheet-grab" data-testid="sheet-grab" />}
        {sheet.render(close)}
      </div>
    </div>
  );
}

/** How many overlays are holding the page, and where it was when the first did. */
let pageHolds = 0;
let heldOffset = 0;

/**
 * Holds the page still behind an open sheet, or any other modal layer.
 *
 * `overflow: hidden` on the body is not enough on iOS, which scrolls the page
 * under a fixed overlay anyway; pinning the body at its current offset and
 * restoring the offset afterwards is.
 *
 * Counted, because two layers can hold it at once (a sheet opened from the
 * coach's modal panel): only the first pins the body, so the offset it saves
 * is the page's and not the pinned body's zero, and only the last lets go.
 */
export function usePageHeld(held: boolean) {
  useEffect(() => {
    if (!held) return;
    if (pageHolds === 0) {
      heldOffset = window.scrollY || 0;
      Object.assign(document.body.style, {
        position: "fixed",
        top: `${-heldOffset}px`,
        left: "0",
        right: "0",
        width: "100%",
      });
    }
    pageHolds += 1;
    return () => {
      pageHolds -= 1;
      if (pageHolds > 0) return;
      Object.assign(document.body.style, {
        position: "",
        top: "",
        left: "",
        right: "",
        width: "",
      });
      window.scrollTo(0, heldOffset);
    };
  }, [held]);
}

/**
 * Mounted once, in the signed-in layout. Renders the store's sheet stack into
 * `#modal-root`; nothing when the stack is empty.
 */
export function Sheets() {
  const { sheets } = useUiState();
  const top = sheets.at(-1);
  usePageHeld(top !== undefined);

  // Escape closes the top frame unless it is locked.
  useEffect(() => {
    if (!top) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || top.locked) return;
      event.preventDefault();
      closeSheet(top.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [top]);

  if (!top) return null;
  return (
    <div id="modal-root" className="nx-modal-root">
      {sheets.map((sheet) => (
        <Frame key={sheet.id} sheet={sheet} isTop={sheet === top} />
      ))}
    </div>
  );
}
