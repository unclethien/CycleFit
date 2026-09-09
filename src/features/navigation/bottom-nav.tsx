/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/TabBar.jsx), licensed AGPL-3.0-or-later; see
 * NOTICE.md. Adapted: the tabs are next/link anchors and the Start button
 * reads the active session from the offline snapshot and queue rather than a
 * store.
 */
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";

import { Icon, type IconName } from "@/components/icon";
import { readUserIdCookie } from "@/lib/auth/user-cookie";
import { getOfflineDb, readSnapshot } from "@/lib/offline/db";
import { listAllOps } from "@/lib/offline/queue";
import { workoutKeys } from "@/lib/query/keys";
import { resolveActiveSession } from "@/lib/workouts/active-session";

/**
 * The five-slot tab bar (DESIGN_SYSTEM.md §4): Today, Plan, the raised Start
 * button, Stats and Library. Rendered by the `(app)` layout so every signed-in
 * screen carries it without any page knowing.
 *
 * The `library-link` test id stays because the specs click it. History has no
 * tab of its own: it is a segment of Stats, and `/history` redirects there.
 */

type Tab = {
  href: string;
  label: string;
  icon: IconName;
  testId: string;
  /** Extra route prefixes that belong to this tab. */
  owns?: readonly string[];
};

const LEFT_TABS: readonly Tab[] = [
  { href: "/today", label: "Today", icon: "house", testId: "nav-today" },
  { href: "/plan", label: "Plan", icon: "calendar", testId: "nav-plan" },
];

const RIGHT_TABS: readonly Tab[] = [
  {
    href: "/stats",
    label: "Stats",
    icon: "chart",
    testId: "nav-stats",
    // A session detail kept its own route when History became a segment, so
    // the tab has to claim it or the bar goes dark on the screen you reached
    // from it.
    owns: ["/history"],
  },
  {
    href: "/library",
    label: "Library",
    icon: "list",
    testId: "library-link",
    // The inbox is reached from the library header and approves into the
    // catalog, so it belongs to this tab rather than leaving the bar dark.
    owns: ["/inspiration"],
  },
];

/** `/plan/abc` lights Plan; `/planning` would not. */
function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function isTabActive(pathname: string, tab: Tab): boolean {
  return [tab.href, ...(tab.owns ?? [])].some((prefix) => isActive(pathname, prefix));
}

const subscribeToNothing = () => () => {};
const noUser = () => null;

/**
 * Whether a workout is under way, read the way the logger reads it: the cached
 * snapshot plus the queue, resolved together (OFFLINE_SYNC.md §2).
 *
 * Read from the cookie and the Dexie tables directly rather than through the
 * layout's sync provider: the bar wants the tables, not the engine, and this
 * read is the same one an offline cold start makes. The keys are the logger's
 * own, so a set logged on `/workout` updates this through the shared cache
 * rather than through a second read.
 */
function useHasActiveSession(): boolean {
  // Server renders have no cookie; the client's first answer replaces null
  // without a hydration mismatch because the store API allows them to differ.
  const userId = useSyncExternalStore(subscribeToNothing, readUserIdCookie, noUser);
  const db = userId === null ? null : getOfflineDb(userId);

  const cached = useQuery({
    queryKey: workoutKeys.cachedSnapshot(userId ?? "unavailable"),
    queryFn: () => (db ? readSnapshot(db) : null),
    enabled: db !== null,
    staleTime: Infinity,
    networkMode: "always",
  });
  const ops = useQuery({
    queryKey: workoutKeys.pendingOps(userId ?? "unavailable"),
    queryFn: () => (db ? listAllOps(db) : []),
    enabled: db !== null,
    networkMode: "always",
  });

  if (!cached.data && !ops.data) return false;
  return resolveActiveSession(cached.data ?? null, ops.data ?? []) !== null;
}

function TabLink({ tab, active }: { tab: Tab; active: boolean }) {
  return (
    <Link
      href={tab.href}
      className={active ? "on" : undefined}
      aria-current={active ? "page" : undefined}
      data-testid={tab.testId}
    >
      <Icon name={tab.icon} />
      <span>{tab.label}</span>
    </Link>
  );
}

export function BottomNav() {
  const pathname = usePathname();
  const hasActive = useHasActiveSession();

  return (
    <nav id="tabbar" aria-label="Primary" data-testid="bottom-nav">
      {LEFT_TABS.map((tab) => (
        <TabLink key={tab.href} tab={tab} active={isTabActive(pathname, tab)} />
      ))}
      <Link
        href="/workout"
        className={hasActive ? "start rec" : "start"}
        aria-current={isActive(pathname, "/workout") ? "page" : undefined}
        data-testid="nav-start"
      >
        <span className="cir">
          <Icon name={hasActive ? "play" : "dumbbell"} />
        </span>
        <span>{hasActive ? "Resume" : "Start"}</span>
      </Link>
      {RIGHT_TABS.map((tab) => (
        <TabLink key={tab.href} tab={tab} active={isTabActive(pathname, tab)} />
      ))}
    </nav>
  );
}
