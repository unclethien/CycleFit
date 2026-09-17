"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import type { CSSProperties, KeyboardEvent, ReactNode } from "react";

import { Icon } from "@/components/icon";
import { minimizeCoach, openCoach } from "@/features/coach/coach-panel-store";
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
 * As a panel it is non-modal on purpose (DESIGN_SYSTEM.md §4):
 * `aria-modal="false"`, no Tab trap and no body scroll lock, because the screen
 * behind it is exactly what the panel exists to let the user read. Focus still
 * moves in on open and back to the opener on minimize, and Escape from inside
 * minimizes.
 *
 * As the route it is the page: the bubble is out of the way, the dialog
 * semantics are gone, and the frame carries the screen's only main landmark and
 * its heading.
 */

/** Panel over the screen, or the whole of `/coach`. */
export type CoachView = "panel" | "route";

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
  const asPanel = view === "panel";
  const panelOpen = asPanel && !frameHidden;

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
    if (!panelOpen) return undefined;
    const opener = document.activeElement;
    const el = frame.current;
    if (el) {
      const composer = el.querySelector<HTMLTextAreaElement>(
        '[data-testid="coach-input"]',
      );
      const target =
        composer !== null && !composer.disabled ? composer : minimize.current;
      target?.focus({ preventScroll: true });
    }
    return () => {
      if (opener instanceof HTMLElement && document.contains(opener))
        opener.focus({ preventScroll: true });
    };
  }, [panelOpen]);

  // Escape only while focus is inside: the panel is not modal, so it has no
  // claim on the key from anywhere else on the screen.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    minimizeCoach();
  };

  // `tucked` keeps the bubble in the DOM and in the tab order while the panel
  // covers it, so minimizing has somewhere to put focus back.
  const bubbleClass =
    [panelOpen ? "tucked" : null, pendingProposal ? "waiting" : null]
      .filter((name) => name !== null)
      .join(" ") || undefined;

  return (
    <>
      <button
        id="coach-bubble"
        type="button"
        className={bubbleClass}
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
        className={asPanel ? undefined : "full"}
        role={asPanel ? "dialog" : "main"}
        aria-modal={asPanel ? "false" : undefined}
        aria-label={asPanel ? coachName : undefined}
        hidden={frameHidden}
        style={{ "--kb": `${String(keyboard)}px` } as CSSProperties}
        onKeyDown={asPanel ? onKeyDown : undefined}
        data-testid="coach-panel"
      >
        <header className="hd">
          <div className="nm">
            {asPanel ? (
              coachName
            ) : (
              <>
                <h1>{coachName}</h1>
                <div className="sub">
                  Ask about your plan, your log and what to do next
                </div>
              </>
            )}
          </div>

          {asPanel ? (
            <>
              <Link
                href="/coach"
                className="iconbtn"
                aria-label={`Open ${coachName} full screen`}
                data-testid="coach-panel-expand"
              >
                <Icon name="chevronUp" />
              </Link>
              <button
                type="button"
                ref={minimize}
                className="iconbtn"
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
              className="iconbtn"
              aria-label="Today"
              data-testid="coach-route-home"
            >
              <Icon name="house" />
            </Link>
          )}
        </header>

        <div className="bd">{children}</div>
      </section>
    </>
  );
}
