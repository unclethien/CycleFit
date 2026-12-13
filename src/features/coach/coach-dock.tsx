"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  createContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { CSSProperties, KeyboardEvent, ReactNode } from "react";

import { Icon } from "@/components/icon";
import { minimizeCoach, openCoach } from "@/features/coach/coach-panel-store";
import { getUiState } from "@/features/ui/sheet-store";
import { usePageHeld } from "@/features/ui/sheets";
import { useKeyboardInset } from "@/features/ui/use-keyboard-inset";

/**
 * The coach's bubble and the one frame its conversation is ever drawn in.
 *
 * Chrome only: what is inside the frame is handed down by `CoachHost`, which
 * owns the conversation and decides which of these two presentations it is
 * wearing. Nothing here fetches, and nothing here holds conversation state —
 * that is the whole point of the split. The frame element, its `.bd` and the
 * subtree inside it keep their identity across a presentation change, so
 * expanding to the route and coming back is an attribute change rather than a
 * remount.
 *
 * As a panel on a wide screen it is non-modal on purpose (DESIGN_SYSTEM.md
 * §4): `aria-modal="false"`, no Tab trap and no body scroll lock, because the
 * screen behind it is exactly what the panel exists to let the user read.
 * Below 768px it already covers most of the screen, so there it is modal:
 * focus stays inside, the page behind is inert and held still. Either way
 * focus moves in on open and back out on minimize, and Escape minimizes from
 * wherever focus is, once no sheet is open to take it first.
 *
 * As the route it is the page: the bubble is out of the way, the dialog
 * semantics are gone, and the frame carries the screen's only main landmark and
 * its heading.
 */

/** Panel over the screen, or the whole of `/coach`. */
export type CoachView = "panel" | "route";

/**
 * Where the conversation puts its menu: a place in the frame's header, handed
 * down because the conversation is the frame's child and owns what the menu
 * does. Null outside a frame.
 */
export const CoachHeaderSlot = createContext<HTMLElement | null>(null);

/** The panel's wide layout starts here; the stylesheet says the same. */
const WIDE = "(min-width: 768px)";

/** The page behind a modal panel: the shell and the tab bar, nothing else. */
const BEHIND = [".app-shell", "#tabbar"] as const;

const TABBABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function subscribeWide(onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => {};
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

// An engine with no `matchMedia` gets the documented wide behaviour.
const readWide = (): boolean =>
  typeof window.matchMedia !== "function" || window.matchMedia(WIDE).matches;

/** Whether the screen is wide enough for the non-modal panel. */
function useWideScreen(): boolean {
  return useSyncExternalStore(subscribeWide, readWide, () => true);
}

export function CoachDock({
  view,
  coachName,
  pendingProposal,
  bubbleHidden,
  frameHidden,
  children,
}: {
  view: CoachView;
  coachName: string;
  /** A review the conversation is holding, for the bubble to say so. */
  pendingProposal: boolean;
  bubbleHidden: boolean;
  frameHidden: boolean;
  children: ReactNode;
}) {
  const frame = useRef<HTMLElement>(null);
  const minimize = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLButtonElement>(null);
  // Set by Escape, so the panel hands focus to the bubble rather than to
  // wherever focus had wandered to underneath.
  const escaped = useRef(false);
  // What had focus when the panel opened, read before the page behind it went
  // inert, so closing can hand focus back to it.
  const opener = useRef<Element | null>(null);
  const [menuSlot, setMenuSlot] = useState<HTMLElement | null>(null);
  const asPanel = view === "panel";
  const panelOpen = asPanel && !frameHidden;
  const wide = useWideScreen();
  const modal = panelOpen && !wide;

  /*
   * How much of the screen the on-screen keyboard is covering, published to
   * the stylesheet. The frame is fixed to the viewport, so on iOS — where the
   * keyboard does not resize the layout viewport — the composer would sit
   * behind it. The rules read `--kb` to lift the frame's bottom edge onto the
   * keyboard and take the same amount off its height. Both presentations are
   * the same fixed element, so both get it.
   */
  const keyboard = useKeyboardInset();

  /*
   * Focus moves into the panel as it opens and back to whatever opened it — the
   * bubble or an entry card — as it minimizes, the same courtesy the sheet
   * stack does. The composer is the destination when it can take a message;
   * offline, or with no model behind the coach, it is disabled and the control
   * that closes the panel again is the honest place to land.
   *
   * Only as a panel. Arriving on `/coach` is a navigation, and a navigation
   * that moves the caret into a text box is one that scrolls the page out from
   * under whoever was reading it.
   */
  useEffect(() => {
    if (!panelOpen) return;
    opener.current = document.activeElement;
    const el = frame.current;
    if (el) {
      const composer = el.querySelector<HTMLTextAreaElement>(
        '[data-testid="coach-input"]',
      );
      const target =
        composer !== null && !composer.disabled ? composer : minimize.current;
      target?.focus({ preventScroll: true });
    }
  }, [panelOpen]);

  /*
   * Escape minimizes from wherever focus is, even after it has wandered into
   * the page behind a wide panel. A sheet takes the key first: the stack
   * listens on the window too, and a sheet that is open (closed by this same
   * press, or locked and refusing it) means this press was not for the panel.
   */
  useEffect(() => {
    if (!panelOpen) return undefined;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (getUiState().sheets.length > 0) return;
      event.preventDefault();
      escaped.current = true;
      minimizeCoach();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panelOpen]);

  /*
   * Modal at phone width: the page behind cannot be reached or scrolled. Only
   * the shell and the tab bar go inert — the sheet stack, the toast and this
   * frame are their siblings and stay live, so a sheet opened from the panel
   * still works. Every way out (minimize, Escape, expanding, a route that
   * hides the panel, unmounting, a resize past 768px) ends `modal`, and the
   * cleanup undoes it all.
   */
  usePageHeld(modal);
  useEffect(() => {
    if (!modal) return undefined;
    const behind = BEHIND.map((selector) => document.querySelector(selector)).filter(
      (element): element is Element =>
        element !== null && !element.hasAttribute("inert"),
    );
    for (const element of behind) element.setAttribute("inert", "");
    return () => {
      for (const element of behind) element.removeAttribute("inert");
    };
  }, [modal]);

  /*
   * Focus goes back as the panel closes: to the bubble after Escape, otherwise
   * to whatever opened it. Declared after the page hold and the `inert` effect
   * on purpose — React runs cleanups in declaration order, and a browser
   * refuses focus inside an inert subtree, so an entry card in the shell can
   * only take focus back once the page behind is live again.
   */
  useEffect(() => {
    if (!panelOpen) return undefined;
    const home = bubble.current;
    return () => {
      const back =
        escaped.current && home !== null && !home.hidden ? home : opener.current;
      escaped.current = false;
      opener.current = null;
      if (back instanceof HTMLElement && document.contains(back))
        back.focus({ preventScroll: true });
    };
  }, [panelOpen]);

  /*
   * A modal panel covers the whole screen, so a route change under it — a link
   * followed from inside it, an approval that opens a plan, the browser's Back —
   * would leave it over a page the person came to see. It closes instead; a
   * wide panel sits beside the page and stays.
   */
  const pathname = usePathname();
  const shownOn = useRef(pathname);
  useEffect(() => {
    if (shownOn.current === pathname) return;
    shownOn.current = pathname;
    if (modal) minimizeCoach();
  }, [pathname, modal]);

  // Tab and Shift+Tab wrap inside a modal panel.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!modal || event.key !== "Tab" || frame.current === null) return;
    const stops = Array.from(
      frame.current.querySelectorAll<HTMLElement>(TABBABLE),
    ).filter(
      (element) => !element.closest("[hidden]") && !element.matches(":disabled"),
    );
    const first = stops[0];
    const last = stops.at(-1);
    if (first === undefined || last === undefined) return;
    const active = document.activeElement;
    // From a spot that is not a stop (a card focused by script), wrap as well.
    const outside = !stops.some((stop) => stop === active);
    if (outside || (event.shiftKey ? active === first : active === last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  };

  return (
    <>
      {/* Tucked keeps the bubble in the DOM and in the tab order while the
          panel covers it, so minimizing has somewhere to put focus back. */}
      <button
        id="coach-bubble"
        ref={bubble}
        type="button"
        data-tucked={panelOpen || undefined}
        data-waiting={pendingProposal || undefined}
        hidden={bubbleHidden}
        tabIndex={panelOpen ? -1 : undefined}
        aria-expanded={panelOpen}
        aria-label={
          pendingProposal ? `Ask ${coachName}, 1 change waiting` : `Ask ${coachName}`
        }
        data-testid="coach-bubble"
        onClick={() => openCoach()}
      >
        <Icon name="bubble" />
      </button>

      <section
        id="coach-panel"
        ref={frame}
        data-presentation={asPanel ? "panel" : "full"}
        role={asPanel ? "dialog" : "main"}
        aria-modal={asPanel ? (modal ? "true" : "false") : undefined}
        aria-label={asPanel ? coachName : undefined}
        hidden={frameHidden}
        style={{ "--kb": `${String(keyboard)}px` } as CSSProperties}
        onKeyDown={modal ? onKeyDown : undefined}
        data-testid="coach-panel"
      >
        <header>
          {asPanel ? (
            <p className="nx-coach-name">{coachName}</p>
          ) : (
            <div>
              <h1>{coachName}</h1>
              <p className="nx-pagehdr-sub">
                Ask about your plan, your log and what to do next
              </p>
            </div>
          )}

          {/* The conversation's menu lands here (Delete conversation). */}
          <div className="nx-coach-menu" ref={setMenuSlot} />

          {asPanel ? (
            <>
              <Link
                href="/coach"
                className="nx-iconbtn"
                aria-label={`Open ${coachName} full screen`}
                data-testid="coach-panel-expand"
              >
                <Icon name="chevronUp" />
              </Link>
              <button
                type="button"
                ref={minimize}
                className="nx-iconbtn"
                aria-label={`Minimize ${coachName}`}
                data-testid="coach-panel-minimize"
                onClick={() => minimizeCoach()}
              >
                <Icon name="chevronDown" />
              </button>
            </>
          ) : (
            <Link
              href="/today"
              className="nx-iconbtn"
              aria-label="Today"
              data-testid="coach-route-home"
            >
              <Icon name="house" />
            </Link>
          )}
        </header>

        <div className="nx-coach-body">
          <CoachHeaderSlot value={menuSlot}>{children}</CoachHeaderSlot>
        </div>
      </section>
    </>
  );
}
