"use client";

import { Icon } from "@/components/icon";
import { openCoach } from "@/features/coach/coach-panel-store";

/**
 * The way into the conversation, under the name the user chose.
 *
 * One component for every screen that offers it (Today, the plan list, a
 * cycle) so the coach is called the same thing everywhere — the name is a
 * saved preference, and an entry point that says "Ask the coach" while the
 * screen it opens says "Kai" is the app disagreeing with itself. No new
 * bottom-nav slot: the coach is reached from the screens it can talk about.
 *
 * A button, not a link: the conversation opens over the screen the question is
 * about, so the plan the answer talks about is still there behind it and the
 * URL does not move. `/coach` is still a route, reached from the panel's own
 * header or a deep link.
 */
export function CoachEntry({
  coachName,
  subtitle,
  testId = "coach-entry",
  cycleId,
}: {
  coachName: string;
  subtitle: string;
  testId?: string;
  /** The cycle this screen is about, recorded as the thread's context. */
  cycleId?: string;
}) {
  return (
    <div className="list" style={{ marginBottom: 12 }}>
      <button
        type="button"
        className="item"
        data-testid={testId}
        onClick={() => openCoach(cycleId)}
      >
        <span className="lrow-i">
          <Icon name="sparkles" />
        </span>
        <div className="grow">
          <div className="tt">Ask {coachName}</div>
          <div className="ss">{subtitle}</div>
        </div>
        <Icon name="chevronRight" className="chev" />
      </button>
    </div>
  );
}
