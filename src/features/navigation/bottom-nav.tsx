"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { Icon, type IconName } from "@/components/icon";
import { useAccount } from "@/features/auth/account-provider";
import { NEEDS_CONNECTION, useServerUnreachable } from "@/features/offline/online-only";
import { getOfflineDb, readSnapshot } from "@/lib/offline/db";
import { listAllOps } from "@/lib/offline/queue";
import { subscribeToSnapshotCommits } from "@/lib/offline/snapshot-refresh";
import { workoutKeys } from "@/lib/query/keys";
import { resolveActiveSession } from "@/lib/workouts/active-session";

/**
 * The tab bar every signed-in screen carries, rendered by the `(app)` layout:
 * Today, Plan, the workout pill in the middle, Stats and Library.
 *
 * History has no tab: it is a segment of Stats and `/history` redirects there.
 * `library-link` keeps its old id because the specs click it.
 *
 * While a workout is open on `/workout` the bar is hidden, not merely dimmed: a
 * mis-tap on a sweaty screen would leave the logger, and a typed but unticked
 * cell is component state that the move would lose. The logger carries its own
 * ways out (abandon, finish, and a plain way back to Today), and the stylesheet
 * hands the bar's height back so the rest dock and the page sit at the screen's
 * edge. Everywhere else, and on `/workout` with nothing under way (the Start
 * briefing), the bar is the way around the app.
 */

type Tab = {
  href: string;
  label: string;
  icon: IconName;
  testId: string;
  /** Routes outside `href` that still belong to this tab. */
  claims?: readonly string[];
  /** The page lands on the offline page with no connection (PWA.md §2). */
  onlineOnly?: true;
};

const TABS_BEFORE: readonly Tab[] = [
  { href: "/today", label: "Today", icon: "house", testId: "nav-today" },
  {
    href: "/plan",
    label: "Plan",
    icon: "calendar",
    testId: "nav-plan",
    onlineOnly: true,
  },
];

const TABS_AFTER: readonly Tab[] = [
  // A finished session kept its own route when History moved into Stats; Stats
  // claims it so the bar is not dark on the screen History opens.
  {
    href: "/stats",
    label: "Stats",
    icon: "chart",
    testId: "nav-stats",
    claims: ["/history"],
    onlineOnly: true,
  },
  // The inspiration inbox is reached from the library and approves into it.
  {
    href: "/library",
    label: "Library",
    icon: "list",
    testId: "library-link",
    claims: ["/inspiration"],
    onlineOnly: true,
  },
];

/** True for the route itself and anything under it, never for a longer name. */
function within(pathname: string, route: string): boolean {
  return pathname === route || pathname.startsWith(`${route}/`);
}

function owns(pathname: string, tab: Tab): boolean {
  return (
    within(pathname, tab.href) || (tab.claims ?? []).some((r) => within(pathname, r))
  );
}

/**
 * Whether a workout is under way on this device.
 *
 * Resolved the way the logger resolves it, from the cached snapshot and the
 * outbox together, so an offline cold start with a session still queued says
 * Resume. The tables are the account's the document belongs to; the server
 * render and hydration have none, and say Start. The query keys are the
 * logger's, so a set logged on `/workout` reaches the bar through the shared
 * cache.
 *
 * The bar also outlives those screens. On Stats or Plan nothing else reads the
 * saved copy, so the bar listens for a new copy committed itself: otherwise a
 * finish delivered there leaves it holding the copy from before, with the
 * workout still open, and the next read of the emptied queue says Resume.
 */
function useWorkoutUnderWay(): boolean {
  const { ownerId } = useAccount();
  const db = ownerId === null ? null : getOfflineDb(ownerId);
  const key = ownerId ?? "unavailable";
  const queryClient = useQueryClient();
  const dbName = db?.name ?? null;

  useEffect(() => {
    if (dbName === null) return;
    return subscribeToSnapshotCommits(dbName, () => {
      void queryClient.invalidateQueries({ queryKey: workoutKeys.cachedSnapshot(key) });
    });
  }, [dbName, key, queryClient]);

  const snapshot = useQuery({
    queryKey: workoutKeys.cachedSnapshot(key),
    queryFn: () => (db ? readSnapshot(db) : null),
    enabled: db !== null,
    staleTime: Infinity,
    networkMode: "always",
  });
  const outbox = useQuery({
    queryKey: workoutKeys.pendingOps(key),
    queryFn: () => (db ? listAllOps(db) : []),
    enabled: db !== null,
    networkMode: "always",
  });

  if (snapshot.data == null && outbox.data == null) return false;
  return resolveActiveSession(snapshot.data ?? null, outbox.data ?? []) !== null;
}

/**
 * A thin mark across the top of the tab that was tapped while its screen is on
 * the way. The screens render on the server and the route groups carry no
 * loading file, so this is how a slow move says the tap registered. It always
 * occupies its place and only changes opacity, so nothing shifts, and it waits a
 * moment before showing so a quick move never flashes it.
 */
function TabPending() {
  const { pending } = useLinkStatus();
  return (
    <span aria-hidden className="nx-tab-pending" data-pending={pending || undefined} />
  );
}

/**
 * One tab. While the server is out of reach, a tab whose page only loads online
 * says so in its name and reads quieter; it stays a link, because the
 * connection may be back before the signal says so.
 */
function TabLink({
  tab,
  pathname,
  unreachable,
}: {
  tab: Tab;
  pathname: string;
  unreachable: boolean;
}) {
  const current = owns(pathname, tab);
  const marked = unreachable && tab.onlineOnly === true;
  return (
    <Link
      href={tab.href}
      className="nx-tab"
      aria-current={current ? "page" : undefined}
      // The visible label leads the name, so a voice command by the label still lands.
      aria-label={marked ? `${tab.label}, ${NEEDS_CONNECTION}` : undefined}
      data-needs-connection={marked || undefined}
      data-testid={tab.testId}
    >
      <Icon name={tab.icon} />
      <span>{tab.label}</span>
      <TabPending />
    </Link>
  );
}

export function BottomNav() {
  const pathname = usePathname();
  const underWay = useWorkoutUnderWay();
  const inLogger = underWay && within(pathname, "/workout");
  const unreachable = useServerUnreachable();

  return (
    <nav
      id="tabbar"
      className="nx-tabbar"
      aria-label="Primary"
      hidden={inLogger}
      data-testid="bottom-nav"
    >
      <div className="nx-tabbar-row">
        {TABS_BEFORE.map((tab) => (
          <TabLink
            key={tab.href}
            tab={tab}
            pathname={pathname}
            unreachable={unreachable}
          />
        ))}
        <Link
          href="/workout"
          className="nx-tab"
          aria-current={within(pathname, "/workout") ? "page" : undefined}
          data-recording={underWay}
          data-testid="nav-start"
        >
          <span className="nx-tab-pill">
            <Icon name={underWay ? "play" : "dumbbell"} />
          </span>
          <span>{underWay ? "Resume" : "Start"}</span>
          <TabPending />
        </Link>
        {TABS_AFTER.map((tab) => (
          <TabLink
            key={tab.href}
            tab={tab}
            pathname={pathname}
            unreachable={unreachable}
          />
        ))}
      </div>
    </nav>
  );
}
