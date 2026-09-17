"use client";

import { Button } from "@/components/controls";

/**
 * The check-in, recommended rather than demanded.
 *
 * It sits above the workout card because it is answered before training, not
 * after, and it was answered rarely while it lived at the bottom of Today. It
 * is still only a recommendation: no modal, no interstitial, nothing disabled
 * behind it, and "Not today" puts it away until tomorrow. The line naming what
 * the answers are for is the whole argument for spending thirty seconds on it —
 * the coach reads them, and the cycle review measures soreness from them.
 */
export function CheckinPrompt({
  onOpen,
  onSkip,
}: {
  onOpen: () => void;
  onSkip: () => void;
}) {
  return (
    <section className="card" aria-label="Daily check-in" data-testid="checkin-prompt">
      <h2>Check in for today</h2>
      <p className="small" style={{ marginBottom: 12 }}>
        Energy, soreness, sleep and bodyweight. It is what your coach reads before it
        answers, and what the cycle review measures soreness from — answer what you like
        and skip the rest.
      </p>
      <div className="row" style={{ gap: 8 }}>
        <Button
          variant="primary"
          icon="heart"
          onClick={onOpen}
          data-testid="checkin-prompt-open"
        >
          Check in
        </Button>
        <Button onClick={onSkip} data-testid="checkin-prompt-skip">
          Not today
        </Button>
      </div>
    </section>
  );
}
