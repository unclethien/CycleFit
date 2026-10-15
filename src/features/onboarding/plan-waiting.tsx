/**
 * The screen shown while the first cycle is being written.
 *
 * Generating takes long enough to need its own state rather than a relabelled
 * button: under a minute with a quick planner, up to two when one call has to
 * be repaired. The week the planner writes is seven days, so the wait is drawn
 * as seven days of the training graph filling in turn, each over two
 * placeholder rows — a skeleton of the thing being made, not a spinner about
 * nothing.
 *
 * The copy does the honest work: it says what is being written and how long
 * that usually takes, changes after a while so a long wait does not look like
 * a hung one, and says so when the screen is reading the list back to see
 * whether the plan landed anyway. It names the cycle without its length: the
 * start step has just said how many days it runs, and a second figure here
 * would only disagree with it. The
 * days fill in turn; under `prefers-reduced-motion` the world's rule stops
 * them and the words carry the state on their own.
 */

import { useEffect, useRef, type CSSProperties } from "react";

const DAYS = [0, 1, 2, 3, 4, 5, 6] as const;

export type PlanWaitingMood = "writing" | "slow" | "recovering";

const COPY: Record<PlanWaitingMood, { title: string; body: string }> = {
  writing: {
    title: "Writing your first cycle",
    body: "Built around your goal, your days and your equipment. Usually about a minute.",
  },
  slow: {
    title: "Still writing",
    body: "A careful plan can take up to two minutes. Leaving this screen does not stop it; the cycle appears under Plan when it is done.",
  },
  recovering: {
    title: "Still checking for your plan",
    body: "It may already be written. This takes a moment.",
  },
};

export function PlanWaiting({ mood }: { mood: PlanWaitingMood }) {
  const copy = COPY[mood];
  const heading = useRef<HTMLHeadingElement>(null);

  /**
   * The button that was pressed has just left the page, which would drop
   * focus onto the body; the heading takes it instead, so a screen reader
   * reads what happened and later mood changes arrive through the live
   * region. `aria-busy` stays off this region: assistive tech may hold a busy
   * region's announcements until it clears, and this one never does.
   */
  useEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <section
      className="nx-planwait"
      role="status"
      aria-live="polite"
      data-testid="plan-waiting"
      data-mood={mood}
    >
      <ol className="nx-planwait-week" aria-hidden="true">
        {DAYS.map((day) => (
          <li
            key={day}
            className="nx-planwait-day"
            data-testid="planwait-day"
            style={{ "--i": String(day) } as CSSProperties}
          >
            <i />
            <i />
            <i />
          </li>
        ))}
      </ol>
      <h2 tabIndex={-1} ref={heading}>
        {copy.title}
      </h2>
      <p>{copy.body}</p>
    </section>
  );
}
