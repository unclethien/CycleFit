"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";

import { Segmented } from "@/components/nx";
import { BodySegment } from "@/features/stats/body-segment";
import { ExercisesSegment } from "@/features/stats/exercises-segment";
import { HistorySegment } from "@/features/stats/history-segment";
import { OverviewSegment } from "@/features/stats/overview-segment";
import { type StatsTab } from "@/features/stats/stats-tabs";
import { entryUnitFor, type UnitSystem } from "@/lib/workouts/load-units";
import type { SessionSummary } from "@/server/repositories/session-history";

/**
 * `/stats`: looking back, in four readings under one header.
 *
 * Each reading is a tab with its own address (`?tab=`), so a reading is a
 * place: it survives a reload, and a link to it opens it. History lives here
 * as the last tab because Stats is the only home it has.
 */

const TABS = [
  { value: "overview" as const, label: "Overview" },
  { value: "body" as const, label: "Body" },
  { value: "exercises" as const, label: "Exercises" },
  { value: "history" as const, label: "History" },
];

/** The window the Overview reads, in weeks: half a year of squares. */
const OVERVIEW_WEEKS = 26;

export function StatsScreen({
  initialTab,
  sessions,
  nextHistoryCursor,
  unitSystem,
}: {
  initialTab: StatsTab;
  /** The first page of History, server-rendered with the page. */
  sessions: readonly SessionSummary[];
  /** Where the pages after `sessions` start, or null when there are none. */
  nextHistoryCursor: string | null;
  unitSystem: UnitSystem;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [tab, setTab] = useState<StatsTab>(initialTab);
  const [openedAt, setOpenedAt] = useState<StatsTab>(initialTab);
  const unit = entryUnitFor(unitSystem);

  /*
   * The address can change under a mounted screen: the tab bar's Stats link
   * from `?tab=body` lands on bare `/stats`, the server hands down a new
   * `initialTab`, and React keeps this instance. Following it during render,
   * not in an effect, means the old tab never paints first.
   */
  if (initialTab !== openedAt) {
    setOpenedAt(initialTab);
    setTab(initialTab);
  }

  // Replaced, not pushed: Back leaves Stats rather than walking its tabs.
  const openTab = (next: StatsTab) => {
    setTab(next);
    router.replace(`${pathname}?tab=${next}`, { scroll: false });
  };

  return (
    <main className="nx-page" data-testid="stats-screen">
      <header className="nx-pagehdr">
        <div>
          <h1>Stats</h1>
          <p className="nx-pagehdr-sub">Progress and history</p>
        </div>
      </header>

      <Segmented
        className="nx-undertabs"
        options={TABS}
        value={tab}
        onChange={openTab}
        aria-label="Stats section"
        testId="stats-tab"
      />

      <div className="grid gap-4">
        {tab === "overview" ? (
          <OverviewSegment weeks={OVERVIEW_WEEKS} unit={unit} />
        ) : null}
        {tab === "body" ? <BodySegment unit={unit} /> : null}
        {tab === "exercises" ? <ExercisesSegment unit={unit} /> : null}
        {tab === "history" ? (
          <HistorySegment sessions={sessions} nextCursor={nextHistoryCursor} />
        ) : null}
      </div>
    </main>
  );
}
