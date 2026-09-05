/**
 * The four readings `/stats` can open on.
 *
 * Its own module, and deliberately not `"use client"`: the page is a Server
 * Component and has to read `?tab=` before it renders. Every export of a client
 * module is a client reference on the server, so reading this list out of
 * `stats-screen.tsx` throws at request time — the page renders, the array does
 * not, and the whole route 500s.
 */
export const STATS_TABS = ["overview", "body", "exercises", "history"] as const;

export type StatsTab = (typeof STATS_TABS)[number];

/** An unknown, missing or repeated `tab` opens the Overview rather than erroring. */
export function readStatsTab(value: string | string[] | undefined): StatsTab {
  const first = Array.isArray(value) ? value[0] : value;
  return STATS_TABS.find((tab) => tab === first) ?? "overview";
}
