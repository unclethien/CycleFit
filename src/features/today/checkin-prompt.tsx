"use client";

import { Button } from "@/components/nx";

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
    <section
      className="nx-box nx-checkin"
      aria-label="Daily check-in"
      data-testid="checkin-prompt"
    >
      <div className="nx-checkin-row">
        <h2 className="nx-checkin-title">Check in for today</h2>
        <div className="nx-checkin-actions">
          <Button
            variant="tinted"
            size="sm"
            icon="heart"
            onClick={onOpen}
            data-testid="checkin-prompt-open"
          >
            Check in
          </Button>
          <Button size="sm" onClick={onSkip} data-testid="checkin-prompt-skip">
            Not today
          </Button>
        </div>
      </div>
      <p className="nx-checkin-why">Your cycle review reads your answers.</p>
    </section>
  );
}
