/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Stats.jsx — the header, the tile strip and the card
 * order), licensed AGPL-3.0-or-later; see NOTICE.md. Adapted: openGym scrolls
 * every card on one page and keeps History as a separate route, while CycleFit
 * puts the four readings behind a Segmented and brings History in as the last
 * segment, because CycleFit's Stats tab is the only home History has.
 */
"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";

import { Segmented } from "@/components/controls";
import { BodySegment } from "@/features/stats/body-segment";
import { ExercisesSegment } from "@/features/stats/exercises-segment";
import { HistorySegment } from "@/features/stats/history-segment";
import { OverviewSegment } from "@/features/stats/overview-segment";
import { type StatsTab } from "@/features/stats/stats-tabs";
import { entryUnitFor, type UnitSystem } from "@/lib/workouts/load-units";
import type { SessionSummary } from "@/server/repositories/session-history";

/**
 * `/stats` — the analytics hub, four readings deep.
 *
 * Segments rather than one long scroll: openGym's Stats page stacks its cards
 * because it has four of them, and CycleFit's would be six once History moves
 * in. Four labelled segments keep each reading a place you can go back to and
 * link someone else to, which a scroll position is not.
 */

const TAB_OPTIONS = [
  { value: "overview" as const, label: "Overview" },
  { value: "body" as const, label: "Body" },
  { value: "exercises" as const, label: "Exercises" },
  { value: "history" as const, label: "History" },
];

/** The window the Overview reads, in weeks. Half a year of squares. */
const OVERVIEW_WEEKS = 26;

export function StatsScreen({
  initialTab,
  sessions,
  userId,
  unitSystem,
}: {
  initialTab: StatsTab;
  /** History is server-rendered with the page, as it was on `/history`. */
  sessions: readonly SessionSummary[];
  /** The offline queue is one database per user, so the island needs the id. */
  userId: string;
  unitSystem: UnitSystem;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [tab, setTab] = useState<StatsTab>(initialTab);
  const [openedAt, setOpenedAt] = useState<StatsTab>(initialTab);
  const unit = entryUnitFor(unitSystem);

  /*
   * The URL can change under a screen that is already mounted. Tapping the
   * Stats tab while sitting on `?tab=body` navigates to bare `/stats`: the
   * server re-renders and hands down a new `initialTab`, but React keeps this
   * instance and its state, so without this the address bar and the segment on
   * screen stop agreeing — and the link someone shares from there opens
   * something other than what they were looking at.
   *
   * Adjusted during render rather than in an effect: an effect would paint the
   * stale segment first and then swap it, which is a visible flash of the
   * reading the reader just navigated away from.
   */
  if (initialTab !== openedAt) {
    setOpenedAt(initialTab);
    setTab(initialTab);
  }

  /**
   * The address bar follows the segment, so a segment can be linked to.
   *
   * `replace`, not `push`: the finish flow and the tab bar both land here, and
   * making each segment a history entry would turn Back into a control that
   * walks the segments instead of leaving the screen.
   */
  const openTab = (next: StatsTab) => {
    setTab(next);
    router.replace(`${pathname}?tab=${next}`, { scroll: false });
  };

  return (
    <main className="page" data-testid="stats-screen">
      <div className="hdr">
        <div>
          <h1>Stats</h1>
          <div className="sub">Progress and history</div>
        </div>
      </div>

      <Segmented
        options={TAB_OPTIONS}
        value={tab}
        onChange={openTab}
        aria-label="Stats section"
        testId="stats-tab"
      />

      {tab === "overview" ? (
        <OverviewSegment weeks={OVERVIEW_WEEKS} unit={unit} />
      ) : null}
      {tab === "body" ? <BodySegment /> : null}
      {tab === "exercises" ? <ExercisesSegment unit={unit} /> : null}
      {tab === "history" ? (
        <HistorySegment sessions={sessions} userId={userId} />
      ) : null}
    </main>
  );
}
