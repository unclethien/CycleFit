"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { KeyboardEvent } from "react";

import { Icon } from "@/components/icon";
import { CoachConversation } from "@/features/coach/coach-conversation";
import {
  minimizeCoach,
  openCoach,
  useCoachPanel,
} from "@/features/coach/coach-panel-store";
import { readUserIdCookie } from "@/lib/auth/user-cookie";
import { DEFAULT_COACH_PREFERENCES } from "@/lib/coach/preferences";
import { fetchJson } from "@/lib/query/fetch-json";
import { onboardingKeys } from "@/lib/query/keys";

/**
 * The coach's floating bubble and panel, mounted by the `(app)` layout.
 *
 * It lives in the layout because the layout survives client navigation: the
 * conversation stays mounted while the user moves between screens, so a
 * pending proposal can be checked against the plan — and approved from
 * wherever the user ended up — without losing it. Minimizing therefore hides
 * the panel with the `hidden` attribute instead of unmounting it.
 *
 * Non-modal on purpose (DESIGN_SYSTEM.md §4): `aria-modal="false"`, no Tab
 * trap and no body scroll lock, because the screen behind it is exactly what
 * the panel exists to let the user read. Focus still moves in on open and back
 * to the opener on minimize, and Escape from inside minimizes.
 *
 * Nothing here reads the server. The name and whether this deployment has a
 * model are the same client query `/today` makes, so the layout stays free of
 * `cookies()` and `headers()` and the prerendered shells stay static.
 */

/** Routes that own their own coach surface, or their own bottom corner. */
const EXCLUDED = ["/coach", "/workout"] as const;

const subscribeToNothing = () => () => {};
const noUser = () => null;

function excluded(pathname: string): boolean {
  return EXCLUDED.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`),
  );
}

export function CoachDock() {
  const pathname = usePathname();
  const { open, cycleId, pendingProposal } = useCoachPanel();
  const panel = useRef<HTMLElement>(null);
  const minimize = useRef<HTMLButtonElement>(null);
  /*
   * The conversation is mounted by the first open and never unmounted again —
   * that is what carries the draft, the reply in flight and a pending review
   * across a minimize and across navigation. Waiting for the first open keeps
   * a screen nobody asked the coach on from reading their conversation list.
   */
  const [asked, setAsked] = useState(false);

  /*
   * The cookie, not the session query: this is the read the tab bar makes, and
   * the server render has no cookie at all. A null first snapshot means the
   * dock renders nothing during hydration and fills in after it, which is what
   * keeps the prerendered shells free of a mismatch.
   */
  const userId = useSyncExternalStore(subscribeToNothing, readUserIdCookie, noUser);

  const status = useQuery({
    queryKey: onboardingKeys.status(),
    queryFn: () =>
      fetchJson<{
        onboarded: boolean;
        unitSystem: "imperial" | "metric";
        coachName?: string;
        aiEnabled?: boolean;
      }>("/api/onboarding/status"),
    enabled: userId !== null,
    retry: false,
  });

  const aiEnabled = status.data?.aiEnabled === true;
  const coachName = status.data?.coachName ?? DEFAULT_COACH_PREFERENCES.coachName;
  const signedIn = userId !== null && aiEnabled;
  // Off the coach route and the logger the dock only hides: unmounting it would
  // drop a proposal the user is about to check against the workout they start.
  const shown = signedIn && !excluded(pathname);

  // Adjusted during render rather than in an effect, so the composer exists by
  // the time the effect below looks for somewhere to put focus.
  if (open && !asked) setAsked(true);

  /*
   * Focus moves into the panel as it opens and back to whatever opened it — the
   * bubble or an entry card — as it minimizes, the same courtesy the sheet
   * stack does. The composer is the destination when it can take a message;
   * offline, or with no model behind the coach, it is disabled and the control
   * that closes the panel again is the honest place to land.
   */
  useEffect(() => {
    if (!open || !shown) return undefined;
    const opener = document.activeElement;
    const el = panel.current;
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
  }, [open, shown]);

  if (!signedIn) return null;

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
    [open ? "tucked" : null, pendingProposal ? "waiting" : null]
      .filter((name) => name !== null)
      .join(" ") || undefined;

  return (
    <>
      <button
        id="coach-bubble"
        type="button"
        className={bubbleClass}
        hidden={!shown}
        tabIndex={open ? -1 : undefined}
        aria-expanded={open}
        aria-label={
          pendingProposal ? `Ask ${coachName}, 1 change waiting` : `Ask ${coachName}`
        }
        data-testid="coach-bubble"
        onClick={() => openCoach()}
      >
        <Icon name="sparkles" />
      </button>

      <section
        id="coach-panel"
        ref={panel}
        role="dialog"
        aria-modal="false"
        aria-label={coachName}
        hidden={!open || !shown}
        onKeyDown={onKeyDown}
        data-testid="coach-panel"
      >
        <header className="hd">
          <span className="nm">{coachName}</span>
          <Link
            href="/coach"
            className="iconbtn"
            aria-label={`Open ${coachName} full screen`}
            data-testid="coach-panel-expand"
          >
            <Icon name="expand" />
          </Link>
          <button
            type="button"
            ref={minimize}
            className="iconbtn"
            aria-label={`Minimize ${coachName}`}
            data-testid="coach-panel-minimize"
            onClick={() => minimizeCoach()}
          >
            <Icon name="minimize" />
          </button>
        </header>

        <div className="bd">
          {asked ? (
            <CoachConversation
              coachName={coachName}
              aiEnabled={aiEnabled}
              cycleId={cycleId}
              host="panel"
            />
          ) : null}
        </div>
      </section>
    </>
  );
}
