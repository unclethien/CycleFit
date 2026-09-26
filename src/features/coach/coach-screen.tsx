"use client";

import { useEffect } from "react";

import {
  enterCoachRoute,
  leaveCoachRoute,
  useCoachPanel,
} from "@/features/coach/coach-panel-store";

/**
 * `/coach` — the bridge between the verified page and the one conversation.
 *
 * The conversation is not here. It is mounted once by `CoachHost` in the
 * `(app)` layout, which is what lets a draft, a reply in flight and an
 * unapproved proposal survive being expanded to this screen and minimized back
 * to the panel. Moving the subtree into this route would undo exactly that.
 *
 * What this route does own is the three facts the client cannot honestly guess:
 * which account the server verified for this request, the name the user gave
 * the coach, and whether this deployment has a model behind it at all. It hands
 * them to the host and steps aside.
 *
 * Until the host has them it keeps the header and says what is happening, so a
 * direct address or a reload never shows a blank page. Only one of the two is
 * ever on screen, so the screen has one main landmark and one `h1`.
 */
export function CoachScreen({
  userId,
  coachName,
  aiEnabled,
}: {
  /** The account `requirePageUser` verified for this request. */
  userId: string;
  coachName: string;
  /** Whether this deployment has a model behind the coach at all. */
  aiEnabled: boolean;
}) {
  const { route } = useCoachPanel();

  useEffect(() => {
    enterCoachRoute({ userId, coachName, aiEnabled });
    return () => {
      leaveCoachRoute();
    };
  }, [userId, coachName, aiEnabled]);

  if (route !== null) return null;

  return (
    <main className="nx-page" data-testid="coach-route-loading">
      <header className="nx-pagehdr">
        <div>
          <h1>{coachName}</h1>
          <p className="nx-pagehdr-sub">
            Ask about your plan, your log and what to do next
          </p>
        </div>
      </header>
      <p className="nx-coach-note">Opening your conversation…</p>
    </main>
  );
}
