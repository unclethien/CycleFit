/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/TabBar.jsx), licensed AGPL-3.0-or-later; see
 * NOTICE.md. Adapted: the tabs are next/link anchors, Stats points at
 * `/history` until the stats screen exists, and the Start button reads the
 * active session from the offline snapshot and queue rather than a store.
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
 * Stats goes to `/history` until the stats screen lands; the `library-link`
 * test id stays because the specs click it. The `history-link` id left with
 * the History tab — the session detail page keeps its own.
 */

type Tab = { href: string; label: string; icon: IconName; testId: string };

const LEFT_TABS: readonly Tab[] = [
  { href: "/today", label: "Today", icon: "house", testId: "nav-today" },
  { href: "/plan", label: "Plan", icon: "calendar", testId: "nav-plan" },
];

const RIGHT_TABS: readonly Tab[] = [
  { href: "/history", label: "Stats", icon: "chart", testId: "nav-stats" },
  { href: "/library", label: "Library", icon: "list", testId: "library-link" },
];

/** `/plan/abc` lights Plan; `/planning` would not. */
function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

const subscribeToNothing = () => () => {};
const noUser = () => null;

/**
 * Whether a workout is under way, read the way the logger reads it: the cached
 * snapshot plus the queue, resolved together (OFFLINE_SYNC.md §2).
 *
 * The bar sits outside every screen's `SyncEngineProvider` and must not mount
 * a second one, so it reads the cookie and the Dexie tables directly. The
 * keys are the logger's own, so a set logged on `/workout` updates this
 * through the shared cache rather than through a second read.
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
        <TabLink key={tab.href} tab={tab} active={isActive(pathname, tab.href)} />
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
        <TabLink key={tab.href} tab={tab} active={isActive(pathname, tab.href)} />
      ))}
    </nav>
  );
}
