/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Home.jsx, the header and card order), licensed
 * AGPL-3.0-or-later; see NOTICE.md. Adapted: the cards read CycleFit's
 * offline snapshot through the sync engine, the check-in and the sync pill
 * are CycleFit's own, and the screen stays a static shell.
 */
"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";

import { Icon } from "@/components/icon";
import { fetchJson } from "@/lib/query/fetch-json";
import { onboardingKeys } from "@/lib/query/keys";
import { useAccount, useAccountSession } from "@/features/auth/account-provider";
import { CoachEntry } from "@/features/coach/coach-entry";
import { DEFAULT_COACH_PREFERENCES } from "@/lib/coach/preferences";
import { EndedCycleCard } from "@/features/reviews/ended-cycle-card";
import { CheckinSection } from "@/features/today/checkin-form";
import { CycleProgress } from "@/features/today/cycle-progress";
import { OfflineReadiness } from "@/features/today/offline-readiness";
import { TodayPushTriggers } from "@/features/today/push-triggers";
import { WorkoutCard } from "@/features/today/workout-card";
import { TodaySyncBadge } from "@/features/today/today-sync-badge";
import { InstallGuidance } from "@/features/pwa/install-guidance";
import { todayLocalDate } from "@/lib/dates/local-date";
import { greetingFor, greetingParts } from "@/lib/today/greeting";

/**
 * Today — what to do now, and a glance at where the cycle stands.
 *
 * A CLIENT route on purpose (FRONTEND_DATA_ARCHITECTURE.md §1): the MVP-critical
 * scenario is force-quit → airplane mode → cold open, and a Server Component
 * cannot produce HTML without the server. The service worker precaches this
 * shell (PWA.md §2) so the cold open renders, and the cards fill in from the
 * Dexie snapshot before the network is consulted.
 */

/**
 * The device's hour, or `null` on the server and while hydrating.
 *
 * The route is `force-static`: its shell is rendered once, at build time, and
 * precached. A clock read during that render stamps the build machine's hour
 * into HTML that every device hydrates at some other hour, and React discards
 * the tree as a hydration mismatch. So the server snapshot is no hour at all,
 * and the heading says "Today" until the client's first render — the same
 * reason the date line waits for the account to be checked.
 */
const subscribeToNothing = () => () => {};
function useDeviceHour(): number | null {
  return useSyncExternalStore(
    subscribeToNothing,
    () => new Date().getHours(),
    () => null,
  );
}

/** The header's date line, in the device's own words. */
function formatToday(): string {
  return new Date().toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

export function TodayScreen() {
  const router = useRouter();

  /**
   * Who this device belongs to, even with no network, from the document's
   * account — the owner every screen follows (src/lib/auth/account-state.ts).
   *
   * The cards below read the offline queue, which is one database per user, so
   * the cold start this route exists for needs an owner the session endpoint
   * cannot supply in airplane mode; the account carries the one this device
   * knows. The queue itself is opened by the `(app)` layout from the same
   * account; this decides only whether there is anyone to show cards to. See
   * the logger for the trade it accepts.
   */
  const account = useAccount();
  const userId = account.ownerId;
  const pending = account.status === "checking";

  /**
   * What the server last said about that owner: their name for the greeting,
   * or that nobody is signed in any more. Null when it has not answered for
   * this owner — offline, which is expected rather than an error to shout
   * about: the shell must still render.
   */
  const answer = useAccountSession();
  const user = answer?.user ?? null;
  const signedIn = user !== null;
  const offline = account.status === "offline" && answer?.user !== null;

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
      fetchJson<{
        onboarded: boolean;
        unitSystem: "imperial" | "metric";
        /** The saved coach name, so the entry point below is offered by it. */
        coachName?: string;
        aiEnabled?: boolean;
      }>("/api/onboarding/status"),
    enabled: signedIn,
    retry: false,
  });

  const needsOnboarding = onboarding.data?.onboarded === false;

  useEffect(() => {
    if (needsOnboarding) router.replace("/onboarding");
  }, [needsOnboarding, router]);

  const hour = useDeviceHour();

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
      <main className="page" data-testid="today-onboarding-redirect">
        <div className="hdr">
          <div>
            <h1>Today</h1>
            <div className="sub">Setting up your training…</div>
          </div>
        </div>
      </main>
    );
  }

  // Null until the client's first render, where the heading is still "Today".
  const greeting =
    hour === null ? null : greetingParts(greetingFor(hour), user?.displayName ?? null);

  return (
    <main className="page">
      <div className="hdr">
        <div>
          {/*
            The device's clock decides the bucket — the only clock available
            offline. A screen left open across noon keeps the greeting it was
            rendered with.

            The name is a node of its own so it can take a line of its own, and
            the space before it is load-bearing: `display: block` separates the
            two visually, but the heading's text content — and with it its
            accessible name — is still the two nodes run together, and without
            the space a screen reader says "Good morning,Thien".
          */}
          <h1 data-testid="today-greeting">
            {greeting === null ? (
              "Today"
            ) : (
              <>
                {greeting.phrase}
                {greeting.name === null ? null : (
                  <>
                    {" "}
                    <span className="hdr-name">{greeting.name}</span>
                  </>
                )}
              </>
            )}
          </h1>
          {/*
            The date waits for the account to be checked. Rendering it on the
            server would stamp the build's date into a static shell that is
            hydrated on another day.
          */}
          {pending ? null : <div className="sub">{formatToday()}</div>}
        </div>
        {/* Settings stays separate from the bottom bar (PRODUCT_SPEC §13). */}
        <Link
          href="/settings"
          className="iconbtn"
          aria-label="Settings"
          data-testid="settings-link"
        >
          <Icon name="gear" />
        </Link>
      </div>

      {offline ? (
        <p
          className="muted small"
          style={{ margin: "-8px 0 12px" }}
          data-testid="today-offline-notice"
        >
          Offline — showing what this device last saved.
        </p>
      ) : null}

      {pending ? <p className="muted small">Loading…</p> : null}

      {!pending && !offline && !user ? (
        <section className="card">
          <p className="muted small" style={{ marginBottom: 12 }}>
            Sign in to see today’s workout and log your check-in.
          </p>
          <Link href="/login" className="btn primary">
            Sign in
          </Link>
        </section>
      ) : null}

      {(onboarding.data?.onboarded ?? offline) && userId !== null ? (
        <>
          {/*
            Renders nothing. Asks the server whether a cycle-ending or reminder
            notification is due, because this deployment has no scheduler and
            Today is the screen someone opens (docs/PWA.md "Web Push").
          */}
          <TodayPushTriggers />
          <TodaySyncBadge />
          {/*
            Beside the queue pill, never folded into it: "this device can open
            today's workout offline" and "this device has work the server has
            not taken yet" are independent, and either can be true alone.
          */}
          <OfflineReadiness />
          {/*
            A finished cycle is the one thing more urgent than today's workout:
            there is no workout until the next fourteen days are planned. Asked
            for only once the profile has answered, because the question needs a
            connection anyway.
          */}
          <EndedCycleCard enabled={onboarding.data?.onboarded === true} />
          {/*
            The check-in waits for the profile; the workout does not.
            Its bodyweight field is denominated in the user's own unit, and
            defaulting an imperial user to kilograms offline would put the wrong
            unit in front of them at the moment they are least able to notice
            why. The workout card needs nothing from the profile, so it renders
            either way — and it is the one the cold start exists for.
          */}
          {onboarding.data ? (
            <CheckinSection
              date={todayLocalDate()}
              unitSystem={onboarding.data.unitSystem}
            />
          ) : null}
          <WorkoutCard />
          {/*
            Offered only when this deployment has a model behind the coach, and
            only once the status read has answered: an entry point to a screen
            that can only say "not available" is worse than no entry point, and
            offline that answer has not arrived.
          */}
          {onboarding.data?.aiEnabled ? (
            <CoachEntry
              coachName={
                onboarding.data.coachName ?? DEFAULT_COACH_PREFERENCES.coachName
              }
              subtitle="Questions about today’s workout or your plan"
              testId="today-coach-entry"
            />
          ) : null}
          <CycleProgress />
        </>
      ) : null}

      <InstallGuidance />
    </main>
  );
}
