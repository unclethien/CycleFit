/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/Modals.jsx), licensed AGPL-3.0-or-later; see
 * NOTICE.md. Adapted: dialog roles, focus capture and restore, a Tab trap and
 * Escape-to-close, none of which openGym's sheets had. The swipe-to-dismiss and
 * the iOS-safe body scroll lock are copied.
 */
"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, TouchEvent } from "react";

import { closeSheet, useUiState, type SheetEntry } from "./sheet-store";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The control a sheet wants focused first, when that is not its first one: a
 * confirmation marks its way out, so a key still held from the press that
 * opened it lands on Cancel rather than on the delete.
 */
const INITIAL_FOCUS = "[data-autofocus]";

/** What the dialog is named after when the opener gave it no title. */
const HEADING = "h1, h2, h3, h4, h5, h6";

/** A gesture that starts on one of these belongs to the control, not the sheet. */
const NO_DRAG = "input[type=range], [data-nodrag]";

/** Swipe distance past which letting go dismisses instead of springing back. */
const DISMISS_PX = 90;

function initialFocus(el: HTMLElement): HTMLElement {
  const marked = el.querySelector<HTMLElement>(INITIAL_FOCUS);
  if (marked !== null && !marked.matches(":disabled")) return marked;
  return el.querySelector<HTMLElement>(FOCUSABLE) ?? el;
}

// One bottom sheet (or centered dialog) with swipe-to-dismiss.
function Sheet({ sheet, isTop }: { sheet: SheetEntry; isTop: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ startY: number | null; delta: number }>({
    startY: null,
    delta: 0,
  });
  const headingId = useId();
  // Read while rendering, before a child's `autoFocus` has moved anything.
  const [opener] = useState(() => document.activeElement);

  // Focus moves into the sheet as it opens and back to the opener as it closes.
  // A child that took focus itself (`autoFocus`) keeps it.
  useEffect(() => {
    const el = ref.current;
    if (el && !el.contains(document.activeElement)) {
      initialFocus(el).focus({ preventScroll: true });
    }
    return () => {
      if (opener instanceof HTMLElement && document.contains(opener)) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [opener]);

  // Named after its first heading, which is watched for: a body can swap its
  // heading for another without the store, and so this sheet, hearing of it.
  useEffect(() => {
    const el = ref.current;
    if (!el || sheet.title !== undefined) return;
    const link = () => {
      const heading = el.querySelector<HTMLElement>(HEADING);
      if (heading === null) {
        el.removeAttribute("aria-labelledby");
        return;
      }
      if (heading.id === "") {
        // One element holds the generated id at a time.
        const previous = document.getElementById(headingId);
        if (previous !== null && el.contains(previous)) previous.removeAttribute("id");
        heading.id = headingId;
      }
      el.setAttribute("aria-labelledby", heading.id);
    };
    link();
    const observer = new MutationObserver(link);
    observer.observe(el, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      el.removeAttribute("aria-labelledby");
    };
  }, [sheet.title, headingId]);

  const onTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    const el = ref.current;
    const touch = event.touches[0];
    if (!el || !touch) return;
    if (event.target instanceof Element && event.target.closest(NO_DRAG)) {
      drag.current = { startY: null, delta: 0 };
      return;
    }
    drag.current = { startY: el.scrollTop <= 0 ? touch.clientY : null, delta: 0 };
  };

  const onTouchEnd = () => {
    const el = ref.current;
    const d = drag.current;
    if (!el || d.startY === null) return;
    el.style.transition = "transform .2s";
    if (d.delta > DISMISS_PX && !sheet.locked) {
      el.style.transform = "translateY(110%)";
      setTimeout(() => closeSheet(sheet.id), 180);
    } else {
      el.style.transform = "";
    }
    d.startY = null;
  };

  // non-passive touchmove so preventDefault works (bottom sheets only)
  useEffect(() => {
    const el = ref.current;
    if (!el || sheet.kind !== "sheet") return;
    const onTouchMove = (event: globalThis.TouchEvent) => {
      const d = drag.current;
      const touch = event.touches[0];
      if (d.startY === null || !touch) return;
      d.delta = touch.clientY - d.startY;
      if (d.delta > 0 && el.scrollTop <= 0) {
        event.preventDefault();
        el.style.transition = "none";
        el.style.transform = `translateY(${d.delta}px)`;
      } else {
        d.delta = 0;
      }
    };
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => el.removeEventListener("touchmove", onTouchMove);
  }, [sheet.kind]);

  // Tab stays inside the sheet; the page behind it is inert to the keyboard.
  // A held Enter only counts once: its repeats would otherwise press the
  // focused button, close the sheet, and reopen it from the trigger.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.key === "Enter" &&
      event.repeat &&
      !(event.target instanceof HTMLTextAreaElement)
    ) {
      event.preventDefault();
      return;
    }
    if (event.key !== "Tab" || !ref.current) return;
    const nodes = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (nodes.length === 0) {
      event.preventDefault();
      return;
    }
    const first = nodes[0]!;
    const last = nodes[nodes.length - 1]!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const close = () => closeSheet(sheet.id);
  const onBackdrop = () => {
    if (!sheet.locked) close();
  };

  if (sheet.kind === "center") {
    return (
      <div>
        <div className="mback" onClick={onBackdrop} />
        <div
          className="center"
          ref={ref}
          role="dialog"
          aria-modal={isTop}
          aria-label={sheet.title}
          tabIndex={-1}
          onKeyDown={onKeyDown}
        >
          {sheet.render(close)}
        </div>
      </div>
    );
  }
  return (
    <div>
      <div className="mback" onClick={onBackdrop} />
      <div
        className="sheet"
        ref={ref}
        role="dialog"
        aria-modal={isTop}
        aria-label={sheet.title}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        <div className="grab" />
        {sheet.render(close)}
      </div>
    </div>
  );
}

/**
 * Mounted once, in the signed-in layout. Renders the store's sheet stack into
 * `#modal-root`; nothing when the stack is empty.
 */
export function Sheets() {
  const { sheets } = useUiState();
  const open = sheets.length > 0;
  const top = sheets[sheets.length - 1];

  // lock the page behind any open sheet (iOS-safe)
  useEffect(() => {
    if (!open) return;
    const y = window.scrollY || 0;
    const b = document.body.style;
    b.position = "fixed";
    b.top = `${-y}px`;
    b.left = "0";
    b.right = "0";
    b.width = "100%";
    return () => {
      b.position = "";
      b.top = "";
      b.left = "";
      b.right = "";
      b.width = "";
      window.scrollTo(0, y);
    };
  }, [open]);

  // Escape closes the top sheet unless it is locked.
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

  if (!open) return null;
  return (
    <div id="modal-root" className="open">
      {sheets.map((sheet) => (
        <Sheet key={sheet.id} sheet={sheet} isTop={sheet === top} />
      ))}
    </div>
  );
}
