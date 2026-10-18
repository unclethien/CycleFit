"use client";

import { useRef } from "react";

import { Button } from "@/components/nx";
import { CatchUpControl, type MissedChoice } from "@/features/cycles/catch-up-sheet";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { openSheet, type SheetHandle } from "@/features/ui/sheet-store";
import { dayDate } from "@/lib/cycles/describe";
import {
  PLAN_CONTROL_UNAVAILABLE,
  planControlAvailability,
} from "@/lib/cycles/plan-change-client";

/**
 * A skipped workout, offered back above today's own day.
 *
 * It names the most recent one and opens the same flow the Plan menu opens, so
 * the preview and the approval are the same wherever they are reached. Today's
 * own day is drawn beneath it and stays startable: the card is an offer, not a
 * gate, and a user who wants today's workout simply ignores it.
 */
export function CatchUpCard({
  cycleId,
  revision,
  missed,
  todayIsRest,
}: {
  cycleId: string;
  revision: number;
  /** Skipped workouts, most recent first. */
  missed: MissedChoice[];
  /** Today is a rest day, which trades places with the skipped workout. */
  todayIsRest: boolean;
}) {
  const sheet = useRef<SheetHandle | null>(null);
  const { state } = useSyncEngine();
  // Moving the plan needs the server and a drained queue; the card says so
  // before the sheet has to.
  const availability = planControlAvailability(state);
  const offered = missed[0];
  if (offered === undefined) return null;

  const name = offered.name ?? "workout";

  function open(): void {
    sheet.current = openSheet(
      (close) => (
        <div className="nx-plan-flow">
          <CatchUpControl
            cycleId={cycleId}
            revision={revision}
            missed={missed}
            todayIsRest={todayIsRest}
            onBusyChange={(busy) => sheet.current?.lock(busy)}
            onDone={close}
          />
        </div>
      ),
      { title: "Catch up a missed day" },
    );
  }

  return (
    <section className="nx-box" data-testid="today-catch-up">
      <h2 className="nx-box-head nx-day-head">
        <span className="nx-day-name">
          Missed {dayDate(offered.date, 0) || offered.date}
        </span>
        <span className="nx-day-meta">{offered.name ?? "Workout"}</span>
      </h2>
      <div className="nx-day-body">
        <p>
          {todayIsRest
            ? `Do ${name} today? Today’s rest day takes its place.`
            : `Do ${name} today? The days after it move one day later, up to your next rest day.`}
        </p>
        {availability === "ready" || availability === "unknown" ? null : (
          <p className="text-nx-muted" data-testid="catch-up-gate-hint">
            {PLAN_CONTROL_UNAVAILABLE[availability]}
          </p>
        )}
        <Button size="sm" icon="calendar" data-testid="catch-up-open" onClick={open}>
          Do it today
        </Button>
      </div>
    </section>
  );
}
