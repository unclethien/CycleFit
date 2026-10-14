"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";

import { Icon } from "@/components/icon";
import { useAccount, useAccountSession } from "@/features/auth/account-provider";
import { CoachEntry } from "@/features/coach/coach-entry";
import { InstallGuidance } from "@/features/pwa/install-guidance";
import { EndedCycleCard } from "@/features/reviews/ended-cycle-card";
import { CheckinSection } from "@/features/today/checkin-form";
import { CycleProgress } from "@/features/today/cycle-progress";
import { OfflineReadiness } from "@/features/today/offline-readiness";
import { TodayPushTriggers } from "@/features/today/push-triggers";
import { TodayGraph } from "@/features/today/today-graph";
import { TodaySyncBadge } from "@/features/today/today-sync-badge";
import { WorkoutCard } from "@/features/today/workout-card";
import { useWorkoutSnapshot } from "@/features/workouts/use-workout-snapshot";
import { DEFAULT_COACH_PREFERENCES } from "@/lib/coach/preferences";
import { cycleDayCountOf } from "@/lib/workouts/snapshot";
import { todayLocalDate } from "@/lib/dates/local-date";
import { fetchJson } from "@/lib/query/fetch-json";
import { onboardingKeys } from "@/lib/query/keys";
import { greetingFor, greetingParts } from "@/lib/today/greeting";

type OnboardingStatus = {
  onboarded: boolean;
  unitSystem: "imperial" | "metric";
  /** The coach's saved name, so its entry point is offered under it. */
  coachName?: string;
  aiEnabled?: boolean;
};

/**
 * Today: the greeting, the graph of training so far, and what to do now.
 *
 * A client screen on a `force-static` route (FRONTEND_DATA_ARCHITECTURE.md §1):
 * the service worker precaches the shell (PWA.md §2) so a force-quit into
 * airplane mode still opens it, and every card below fills in from this
 * device's own snapshot and queue before the network is asked anything. That
 * is why nothing here is decided by a Server Component, and why anything the
 * build machine would stamp into the shell — the hour, the date — waits for
 * the client.
 */
export function TodayScreen() {
  const router = useRouter();

  // The owner this device knows, even offline; the queue the cards read is
  // theirs. Whether anyone is signed in at all is the server's last answer.
  const account = useAccount();
  const userId = account.ownerId;
  const pending = account.status === "checking";
  const session = useAccountSession();
  const user = session?.user ?? null;
  const offline = account.status === "offline" && session?.user !== null;

  /*
   * A user who has not onboarded has nothing to log, so Today sends them to
   * set up. A query and not a server redirect, because the route is static;
   * and silent when it fails, because onboarding is a network write and an
   * offline user sent to it would lose the cached workout they opened for.
   */
  const onboarding = useQuery({
    queryKey: onboardingKeys.status(),
    queryFn: () => fetchJson<OnboardingStatus>("/api/onboarding/status"),
    enabled: user !== null,
    retry: false,
  });
  const needsOnboarding = onboarding.data?.onboarded === false;

  useEffect(() => {
    if (needsOnboarding) router.replace("/onboarding");
  }, [needsOnboarding, router]);

  const hour = useDeviceHour();

  /*
   * With the redirect under way the screen has nothing on it to press: the
   * ordinary screen would be live for the moment before the navigation lands,
   * and a tap in that moment lands on a link that is already going away.
   */
  if (needsOnboarding) {
    return (
      <main className="nx-page" data-testid="today-onboarding-redirect">
        <header className="nx-todayhdr">
          <div>
            <h1>Today</h1>
          </div>
        </header>
        <p className="text-[length:var(--nx-fs-secondary)] text-nx-muted">
          Setting up your training…
        </p>
      </main>
    );
  }

  const greeting =
    hour === null ? null : greetingParts(greetingFor(hour), user?.displayName ?? null);
  const showCards = (onboarding.data?.onboarded ?? offline) && userId !== null;

  return (
    <main className="nx-page">
      <header className="nx-todayhdr">
        <div>
          {/*
            The hour is read once, at render. A screen left open across noon
            keeps the greeting it opened with, as the date line keeps its date.
            The space before the name is what a screen reader hears between
            the two; the test for the heading's exact text guards it.
          */}
          <h1 className="nx-todayhdr-title" data-testid="today-greeting">
            {greeting === null ? (
              "Today"
            ) : (
              <>
                {greeting.phrase}
                {greeting.name === null ? null : (
                  <>
                    {" "}
                    <span data-testid="today-greeting-name">{greeting.name}</span>
                  </>
                )}
              </>
            )}
          </h1>
          {pending ? null : (
            <p className="nx-todayhdr-date">
              {formatToday()}
              {showCards ? <CycleDay /> : null}
            </p>
          )}
        </div>
        <Link
          href="/settings"
          className="nx-iconbtn"
          aria-label="Settings"
          data-testid="settings-link"
        >
          <Icon name="gear" />
        </Link>
      </header>

      <div className="nx-today">
        {offline ? (
          <p className="nx-today-note" data-testid="today-offline-notice">
            <Icon name="info" />
            Offline — showing what this device last saved.
          </p>
        ) : null}

        {pending ? (
          <p className="text-[length:var(--nx-fs-secondary)] text-nx-muted">Loading…</p>
        ) : null}

        {!pending && !offline && user === null ? (
          <section className="nx-box">
            <div className="nx-day-body">
              <p>Sign in to see today’s workout and log your check-in.</p>
              <Link href="/login" className="nx-link">
                Sign in
              </Link>
            </div>
          </section>
        ) : null}

        {showCards ? (
          <>
            <TodayPushTriggers />
            <TodaySyncBadge />
            <TodayGraph enabled={!offline} />
            {/* A finished cycle comes first: there is no workout until it is reviewed. */}
            <EndedCycleCard enabled={onboarding.data?.onboarded === true} />
            {/*
              The unit comes from the profile, so the check-in waits for the
              status read rather than guessing one: offline that read has not
              arrived, and a wrong default would record the wrong weight.
            */}
            {onboarding.data ? (
              <CheckinSection
                date={todayLocalDate()}
                unitSystem={onboarding.data.unitSystem}
              />
            ) : null}
            <WorkoutCard />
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
            <OfflineReadiness />
          </>
        ) : null}

        <InstallGuidance />
      </div>
    </main>
  );
}

/** Where today sits in the cycle, appended to the date line when there is a plan. */
function CycleDay() {
  const { snapshot } = useWorkoutSnapshot();
  const plan = snapshot?.todayPlan ?? null;
  if (plan === null) return null;
  const days = cycleDayCountOf(plan);
  if (plan.dayOffset < 0 || plan.dayOffset >= days) return null;
  return (
    <>
      {" "}
      · day {plan.dayOffset + 1} of {days}
    </>
  );
}

/** The date line, in the device's own words. */
function formatToday(): string {
  return new Date().toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

/**
 * The device's hour, or null on the server and while hydrating: the shell is
 * rendered once at build time, and an hour stamped into it would mismatch
 * every device that opens it at another one.
 */
const subscribeToNothing = () => () => {};
function useDeviceHour(): number | null {
  return useSyncExternalStore(
    subscribeToNothing,
    () => new Date().getHours(),
    () => null,
  );
}
