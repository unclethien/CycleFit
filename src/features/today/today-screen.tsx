"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";

import { Icon } from "@/components/icon";
import { useAccount, useAccountSession } from "@/features/auth/account-provider";
import {
  EndedCycleCard,
  useEndedCycle,
  type ListedCycle,
} from "@/features/reviews/ended-cycle-card";
import {
  isAccountOffline,
  NEEDS_CONNECTION,
  useServerUnreachable,
} from "@/features/offline/online-only";
import { CheckinSection } from "@/features/today/checkin-form";
import { TodayGraph } from "@/features/today/today-graph";
import { TodayStatusRow } from "@/features/today/today-status-row";
import { DayTitledByPage, WorkoutCard } from "@/features/today/workout-card";
import { FreestyleStart } from "@/features/workouts/freestyle-picker";
import { useProfileNow } from "@/features/today/use-profile-day";
import { useActiveSession } from "@/features/workouts/use-active-session";
import { useCachedSnapshot } from "@/features/workouts/use-workout-snapshot";
import { profileToday } from "@/lib/dates/profile-today";
import { runWithDeadline } from "@/lib/offline/request-deadline";
import { readProfileTimeZone } from "@/lib/offline/workout-readiness";
import { fetchJson } from "@/lib/query/fetch-json";
import { onboardingKeys } from "@/lib/query/keys";
import { greetingFor, greetingParts } from "@/lib/today/greeting";
import { todayTitleFor } from "@/lib/today/title";
import { sessionPlanFor } from "@/lib/workouts/planned-exercise";
import { todayCardFor } from "@/lib/workouts/today-card";
import { isForgotten } from "@/lib/workouts/workout-summary";

/**
 * How long Today waits for the onboarding status before treating the read as
 * failed. Shorter than the sync request deadline on purpose: with no saved copy
 * the screen waits on the session check (10 s), then this, then the live
 * snapshot read, in that order, and a status that has not answered in ten
 * seconds is as good as failed — the workout is shown without the check-in
 * either way. Retries are off, so this is the whole wait.
 */
export const ONBOARDING_STATUS_DEADLINE_MS = 10_000;

type OnboardingStatus = {
  onboarded: boolean;
  unitSystem: "imperial" | "metric";
};

/**
 * Today: the day's workout as the title with the greeting a small line above
 * it, then at most four blocks: what to do now, the check-in, the graph of
 * training so far, and one line for anything that needs attention.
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
  const offline = isAccountOffline(account, session);

  /*
   * A user who has not onboarded has nothing to log, so Today sends them to
   * set up. A query and not a server redirect, because the route is static;
   * and silent when it fails, because onboarding is a network write and an
   * offline user sent to it would lose the cached workout they opened for.
   *
   * Under a deadline, because "fails" has to include "never answers": a radio
   * that dropped without telling the browser holds a plain `fetch` open for as
   * long as the page lives, and the workout behind this read would wait with
   * it. `networkMode: "always"` keeps the query from pausing on a stale
   * `navigator.onLine`, which would read as neither an answer nor a failure.
   */
  const onboarding = useQuery({
    queryKey: onboardingKeys.status(),
    queryFn: ({ signal }) =>
      runWithDeadline(
        (deadlineSignal) =>
          fetchJson<OnboardingStatus>("/api/onboarding/status", {
            signal: deadlineSignal,
          }),
        { deadlineMs: ONBOARDING_STATUS_DEADLINE_MS, cancel: signal },
      ),
    enabled: user !== null,
    retry: false,
    networkMode: "always",
  });
  const needsOnboarding = onboarding.data?.onboarded === false;
  // The profile's zone as the saved snapshot carries it, so the screen and the
  // server agree on which day it is; the device's own zone answers only when no
  // snapshot has been saved yet. A disk read and not the live snapshot: this
  // runs before a new user has a plan, and a fetch made now would be cached as
  // "no plan" until the screen is next mounted.
  const saved = useCachedSnapshot();
  const zone = readProfileTimeZone(saved);
  const endedCycle = useEndedCycle(onboarding.data?.onboarded === true, zone);

  const showCards = (onboarding.data?.onboarded ?? offline) && userId !== null;
  // The server's last word is that nobody is signed in. Not "has not answered":
  // that is `pending`, and an unreachable server is `offline`.
  const signedOut = !pending && !offline && user === null;
  /*
   * The copy this device saved for its owner, drawn without waiting for anyone.
   *
   * Whose it is was settled before this screen mounted: the queue is one
   * IndexedDB database per owner, opened for `account.ownerId` — the companion
   * cookie's owner until the server answers — and `useCachedSnapshot` reads that
   * database and no other. Unlike the logger, which holds its rows back for
   * the live read, Today offers Start from this copy at once, before the
   * account is confirmed. That is deliberate. A write made in that window goes
   * to the cookie owner's queue and is held (a reauth halt) until that owner's
   * session delivers it, exactly as it would offline; the server refuses a
   * mismatched owner, so nothing is ever filed under the wrong account. A later
   * answer that names someone else replaces the document and blocks every
   * screen until it has gone (`AccountProvider`), and a server that has said
   * nobody is signed in takes the copy away again, as it always did.
   */
  const showSaved = saved !== null && userId !== null && !signedOut;
  // The workout needs only to know whose it is. A status read that failed says
  // nothing about the workout on this device, so only a read still in flight
  // holds it back — long enough for a person who has not onboarded to be sent
  // on, not long enough to hide a workout behind an error. A device that
  // already holds a saved copy does not wait at all; see `showSaved`. The
  // check-in below does need the answer, because the profile's unit comes with
  // it.
  const showWorkout = userId !== null && (showCards || onboarding.isError || showSaved);

  // Whether a workout is open, as the workout card will say it: the saved copy
  // with this phone's queue laid over it, so a start nobody has delivered yet
  // counts, and the gap between a delivered start and the refresh that learns of
  // it does not read as "no workout". Asks the server only once the card does.
  const active = useActiveSession({ live: showWorkout, waitForLive: false });
  const workoutOpen = active.session !== null;

  // Whether the ended cycle's review takes the workout's place, decided once
  // for both the slot and the title so they always switch together. Waits for
  // the live read: a session started elsewhere is only known once it answers,
  // and the review must not cover that workout meanwhile. Only the first read
  // is waited for; a later refetch does not flip it.
  const live = useActiveSession({ live: showWorkout });
  const reviewShown = endedCycle !== null && !live.isPending && live.session === null;
  const title = useTodayTitle(active, showWorkout && !reviewShown);
  useEffect(() => {
    if (needsOnboarding) router.replace("/onboarding");
  }, [needsOnboarding, router]);

  const hour = useDeviceHour();
  // Settings only loads online; while the server is out of reach the gear says so.
  const unreachable = useServerUnreachable();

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
  return (
    <main className="nx-page">
      <header className="nx-todayhdr">
        <div>
          {/*
            The hour is read once, at render. A screen left open across noon
            keeps the greeting it opened with, as the date line keeps its date.
            The space before the name is what a screen reader hears between
            the two; the test for the line's exact text guards it. Empty in
            the static shell, which no clock may stamp, and holding its line
            so the title does not move when the device fills it.
          */}
          <p className="nx-todayhdr-greeting" data-testid="today-greeting">
            {greeting === null ? null : (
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
          </p>
          <h1 className="nx-todayhdr-title" data-testid="today-title">
            {title}
          </h1>
          {pending && !showWorkout ? null : (
            <p className="nx-todayhdr-date">{formatToday()}</p>
          )}
        </div>
        <Link
          href="/settings"
          className="nx-iconbtn"
          aria-label={unreachable ? `Settings, ${NEEDS_CONNECTION}` : "Settings"}
          data-needs-connection={unreachable || undefined}
          data-testid="settings-link"
        >
          <Icon name="gear" />
        </Link>
      </header>

      <div className="nx-today">
        {pending && !showWorkout ? (
          <p className="text-[length:var(--nx-fs-secondary)] text-nx-muted">Loading…</p>
        ) : null}

        {signedOut ? (
          <section className="nx-box">
            <div className="nx-day-body">
              <p>Sign in to see today’s workout and log your check-in.</p>
              <Link href="/login" className="nx-link">
                Sign in
              </Link>
            </div>
          </section>
        ) : null}

        {showWorkout ? (
          <DayTitledByPage.Provider value={title}>
            <WorkoutSlot review={reviewShown ? endedCycle : null} />
          </DayTitledByPage.Provider>
        ) : null}

        {showCards ? (
          <>
            {/*
              The unit comes from the profile, so the check-in waits for the
              status read rather than guessing one: offline that read has not
              arrived, and a wrong default would record the wrong weight.
            */}
            {onboarding.data ? (
              <CheckinSection
                date={profileToday(zone)}
                unitSystem={onboarding.data.unitSystem}
              />
            ) : null}
            <TodayGraph enabled={!offline} />
          </>
        ) : null}

        {/* Outside the signed-in cards: someone in a browser tab is told how to install before they sign in. */}
        <TodayStatusRow offline={offline} workoutOpen={workoutOpen} />
      </div>
    </main>
  );
}

/**
 * The first block: today's workout. A finished cycle takes its place, because
 * there is no workout until the cycle is reviewed — unless a session is already
 * under way, which keeps the slot so the way back into it is never put behind
 * a review. `TodayScreen` decides which; while it waits for the live read,
 * `WorkoutCard` draws the saved copy, so nothing here reads "Loading…" over a
 * cached workout.
 */
function WorkoutSlot({ review }: { review: ListedCycle | null }) {
  if (review !== null) {
    return (
      <div className="grid gap-2">
        <EndedCycleCard cycle={review} />
        <FreestyleStart />
      </div>
    );
  }
  return <WorkoutCard />;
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

/**
 * The title Today leads with: the workout under way, else the day the saved
 * copy describes. "Today" while nothing is known yet and when the slot holds
 * something other than a day's workout, such as a cycle waiting for review.
 */
function useTodayTitle(
  active: ReturnType<typeof useActiveSession>,
  shown: boolean,
): string {
  const { session, snapshot, completion, isPending, liveFailed } = active;
  // Ticks each minute while a workout is open, as its card does, so both turn
  // it into an unfinished one at the same twelve-hour mark.
  const now = useProfileNow(
    readProfileTimeZone(snapshot),
    session === null ? {} : { everyMs: 60_000 },
  );
  if (!shown || isPending || (snapshot === null && liveFailed)) return "Today";
  return todayTitleFor({
    card: todayCardFor({ snapshot, completion, now }),
    session:
      session === null
        ? null
        : {
            name: sessionPlanFor(session, snapshot?.todayPlan ?? null)?.name ?? null,
            forgotten: isForgotten(session.startedAt, now.getTime()),
          },
  });
}
