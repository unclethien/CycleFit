"use client";

import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { Icon } from "@/components/icon";
import { OnlineOnlyLink } from "@/features/offline/online-only";
import { profileToday } from "@/lib/dates/profile-today";
import { fetchJson } from "@/lib/query/fetch-json";
import { cycleKeys } from "@/lib/query/keys";

/**
 * Today's way into a review: the card that appears once a cycle's days are
 * behind the reader.
 *
 * Read from the cycle list rather than from the offline snapshot, and that is
 * forced rather than chosen. The snapshot's cycle block IS today's plan, and
 * `buildTodayPlan` returns null the moment the offset leaves the cycle's
 * days — deliberately, so the last day's workout is not re-offered forever.
 * An ended cycle therefore has no snapshot block to hang a date on, and the
 * two honest alternatives were a whole new snapshot key (which costs every
 * cached device one "no workout" cold start) or this. It also costs nothing
 * offline: computing a review is a request, so a card offering one has no work
 * to do without a connection.
 *
 * Only an `active` cycle whose window has closed is offered. Measuring a cycle
 * completes it, so the card clears itself the moment the review exists rather
 * than needing to be told.
 */

const cycleListSchema = z.object({
  cycles: z.array(
    z.object({
      id: z.uuid(),
      status: z.enum(["draft", "active", "completed", "archived"]),
      endsOn: z.iso.date(),
    }),
  ),
});

export type ListedCycle = z.infer<typeof cycleListSchema>["cycles"][number];

/** The cycle whose window closed and which nobody has measured yet. */
export function findEndedCycle(
  cycles: readonly ListedCycle[],
  today: string,
): ListedCycle | null {
  return (
    cycles.find((cycle) => cycle.status === "active" && cycle.endsOn < today) ?? null
  );
}

/**
 * The ended cycle, if there is one, from the cycle list.
 *
 * Its own hook, apart from the card, because Today gives the card the workout's
 * place and so needs to know before it draws either.
 */
export function useEndedCycle(
  enabled: boolean,
  /** The profile's zone, so "ended" is judged on the day the server uses. */
  zone: string | null = null,
): ListedCycle | null {
  const cycles = useQuery({
    queryKey: cycleKeys.list(),
    queryFn: async ({ signal }) =>
      cycleListSchema.parse(await fetchJson<unknown>("/api/cycles", { signal })).cycles,
    enabled,
    // Offline this rejects, and there is nothing to say about it here: the
    // screen's own offline notice already covers it.
    retry: false,
  });

  /*
   * Today in the profile's zone (the device's when none is known), read only once
   * there is a list to compare it against.
   * `/today` is a static shell, so a clock read whose result reached the markup
   * would stamp the build machine's date into HTML hydrated on another day.
   */
  return cycles.data === undefined
    ? null
    : findEndedCycle(cycles.data, profileToday(zone));
}

export function EndedCycleCard({ cycle: ended }: { cycle: ListedCycle }) {
  return (
    <section className="nx-box" aria-label="Cycle finished" data-testid="cycle-ended">
      {/* Today's own box head and body, since this is one of Today's boxes. */}
      <h2 className="nx-box-head nx-day-head">
        <span className="nx-day-name">Cycle finished</span>
      </h2>
      <div className="nx-day-body">
        <p>
          Your cycle finished. Review it, and plan the next fortnight from what it says.
        </p>
        <OnlineOnlyLink
          href={`/review/${ended.id}?measure=1`}
          className="nx-btn"
          data-variant="primary"
          data-testid="cycle-ended-link"
        >
          <Icon name="chartLine" />
          <span>Review this cycle</span>
        </OnlineOnlyLink>
      </div>
    </section>
  );
}
