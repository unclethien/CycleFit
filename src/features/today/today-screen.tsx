"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { fetchJson } from "@/lib/query/fetch-json";
import { authKeys, onboardingKeys } from "@/lib/query/keys";
import { CheckinForm } from "@/features/today/checkin-form";
import { WorkoutCard } from "@/features/today/workout-card";
import { TodaySyncBadge } from "@/features/today/today-sync-badge";
import { InstallGuidance } from "@/features/pwa/install-guidance";
import { SyncEngineProvider } from "@/features/offline/sync-engine-provider";
import { readUserIdCookie } from "@/lib/auth/user-cookie";
import type { SessionUser } from "@/server/auth/session";

/**
 * Today screen — Phase 1 shell.
 *
 * A CLIENT route on purpose (FRONTEND_DATA_ARCHITECTURE.md §1): the MVP-critical
 * scenario is force-quit → airplane mode → cold open, and a Server Component
 * cannot produce HTML without the server. The service worker precaches this
 * shell (PWA.md §2) so the cold open renders; Phase 3 fills it in from the
 * Dexie snapshot before the network is consulted.
 *
 * Phase 1 only proves the shell renders and the session resolves. There is no
 * workout to show yet.
 */
/**
 * Today in the user's own zone. A UTC read is yesterday for anyone training in
 * the evening west of Greenwich, and `daily_checkins` is keyed on the calendar
 * date rather than an instant.
 */
function todayLocalDate(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 10);
}

export function TodayScreen() {
  const router = useRouter();

  const session = useQuery({
    queryKey: authKeys.session(),
    queryFn: () => fetchJson<{ user: SessionUser | null }>("/api/auth/session"),
    // Offline this rejects, and that is expected rather than an error state to
    // shout about — the shell must still render.
    retry: false,
  });

  const signedIn = session.data?.user != null;

  /**
   * Who this device belongs to, even with no network.
   *
   * The offline queue is one database per user, so the cold start this route
   * exists for needs an id the session endpoint cannot supply in airplane mode.
   * See the same read in the logger for the trade this accepts.
   */
  const userId = session.data?.user?.id ?? readUserIdCookie();

  /**
   * A signed-in user who has not onboarded has no cycle and nothing to log, so
   * this screen sends them to set one up.
   *
   * The check is a query rather than a Server Component redirect because this
   * route is `force-static` — its shell is precached so a force-quit into
   * airplane mode still opens (PWA.md §2), and a server render would defeat
   * that. It follows that the redirect must be silent when the request fails:
   * onboarding is a network write, so bouncing an offline user to a form they
   * cannot submit would take away the cached workout they opened the app for.
   */
  const onboarding = useQuery({
    queryKey: onboardingKeys.status(),
    queryFn: () =>
      fetchJson<{ onboarded: boolean; unitSystem: "imperial" | "metric" }>(
        "/api/onboarding/status",
      ),
    enabled: signedIn,
    retry: false,
  });

  const needsOnboarding = onboarding.data?.onboarded === false;

  useEffect(() => {
    if (needsOnboarding) router.replace("/onboarding");
  }, [needsOnboarding, router]);

  const offline = session.isError;

  /**
   * While the redirect is in flight, render a screen with nothing on it to
   * click.
   *
   * A client-side replace cannot happen before hydration, so there is always a
   * window where the ordinary screen is interactive and about to be navigated
   * away from. Leaving the nav up during it means a tap can land on a link that
   * is detached before the click resolves, and the user ends up somewhere they
   * did not choose — or nowhere at all.
   */
  if (needsOnboarding) {
    return (
      <main
        className="mx-auto flex min-h-dvh max-w-md flex-col gap-6 px-6 py-10"
        data-testid="today-onboarding-redirect"
      >
        <h1 className="text-2xl font-semibold">Today</h1>
        <p className="text-[var(--color-ink-muted)]">Setting up your training…</p>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-6 px-6 py-10">
      <header className="flex items-baseline justify-between">
        <h1 className="text-2xl font-semibold">Today</h1>
        <nav className="flex items-center gap-4 text-sm">
          {/*
            Not the full bottom bar §13 describes — D6 owns the nav, and
            `/inspiration` would open an empty screen before Phase 6. History
            goes beside the links that already exist so a finished workout is
            reachable from the screen the finish flow lands on.
          */}
          <Link href="/history" className="underline" data-testid="history-link">
            History
          </Link>
          <Link href="/library" className="underline" data-testid="library-link">
            Library
          </Link>
          <Link
            href="/settings"
            className="text-[var(--color-ink-muted)] underline"
            data-testid="settings-link"
          >
            Settings
          </Link>
        </nav>
      </header>

      {offline ? (
        <p
          className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3 text-sm text-[var(--color-ink-muted)]"
          data-testid="today-offline-notice"
        >
          Offline — showing the last version saved on this device.
        </p>
      ) : null}

      {session.isPending ? (
        <p className="text-[var(--color-ink-muted)]">Loading…</p>
      ) : null}

      {session.data?.user ? (
        <p data-testid="today-greeting">
          Signed in as{" "}
          <span className="font-medium">{session.data.user.displayName}</span>.
        </p>
      ) : null}

      {!session.isPending && !offline && !session.data?.user ? (
        <p>
          <Link href="/login" className="underline">
            Sign in
          </Link>{" "}
          to start training.
        </p>
      ) : null}

      <InstallGuidance />

      {(onboarding.data?.onboarded ?? offline) && userId !== null ? (
        <SyncEngineProvider userId={userId}>
          <TodaySyncBadge />
          <WorkoutCard />
          {/*
            The check-in waits for the profile; the workout does not.
            Its bodyweight field is denominated in the user's own unit, and
            defaulting an imperial user to kilograms offline would put the wrong
            unit in front of them at the moment they are least able to notice
            why. The workout card needs nothing from the profile, so it renders
            either way — and it is the one the cold start exists for.
          */}
          {onboarding.data ? (
            <CheckinForm
              date={todayLocalDate()}
              unitSystem={onboarding.data.unitSystem}
            />
          ) : null}
        </SyncEngineProvider>
      ) : null}

      {signedIn ? (
        <Link href="/plan" className="text-sm underline" data-testid="today-plan-link">
          Go to plans
        </Link>
      ) : null}
    </main>
  );
}
