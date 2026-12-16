"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useId, useRef, useState } from "react";

import { Icon } from "@/components/icon";
import { Button } from "@/components/nx";
import { TargetText } from "@/components/target-text";
import { OnlineOnlyLink, useServerUnreachable } from "@/features/offline/online-only";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { CatchUpCard } from "@/features/today/catch-up-card";
import { RestTodayControl } from "@/features/today/rest-today-control";
import { ExercisePreview } from "@/features/today/exercise-preview";
import { usePlanRefresh } from "@/features/today/use-plan-refresh";
import { useProfileNow } from "@/features/today/use-profile-day";
import { useStartToday } from "@/features/today/use-start-today";
import { WorkoutDurationControl } from "@/features/today/workout-duration-control";
import { missesIfFinished } from "@/domain/progression/finish-misses";
import { openSheet } from "@/features/ui/sheet-store";
import { AbandonConfirm, FinishSheet } from "@/features/workouts/finish-workout";
import { FreestyleStart } from "@/features/workouts/freestyle-picker";
import { useActiveSession } from "@/features/workouts/use-active-session";
import { shiftDate } from "@/lib/cycles/start-date";
import { dayDate, formatDateRange } from "@/lib/cycles/describe";
import { profileToday } from "@/lib/dates/profile-today";
import { upcomingTitle, workoutName } from "@/lib/today/title";
import { readProfileTimeZone } from "@/lib/offline/workout-readiness";
import type { TodayCompletion } from "@/lib/workouts/active-session";
import { entryUnitFor } from "@/lib/workouts/load-units";
import { openingTargets } from "@/lib/workouts/materialize-session";
import { sidesFor } from "@/lib/workouts/modality";
import {
  formatTarget,
  plannedTarget,
  planRepRange,
  sharedTempo,
  targetLine,
  type TargetForm,
} from "@/lib/workouts/target-copy";
import { plannedExerciseFor, sessionPlanFor } from "@/lib/workouts/planned-exercise";
import {
  offersFreestyle,
  todayCardFor,
  type TodayCard,
} from "@/lib/workouts/today-card";
import {
  clockLabel,
  completedSetCount,
  elapsedSeconds,
  formatElapsed,
  isForgotten,
  startedLabel,
} from "@/lib/workouts/workout-summary";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
  WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";

type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];

/**
 * Today's workout, as one box: the day's name and size in its header, the
 * exercises as its rows (each opens a preview of that exercise), and under it
 * the one way in.
 *
 * A session already under way replaces all of it with the way back, because
 * starting a second one is never what the person opened Today for. Everything
 * reads the offline snapshot, so the box draws the same in airplane mode.
 */
export function WorkoutCard() {
  const { session, snapshot, completion, isPending, liveFailed } = useActiveSession({
    waitForLive: false,
  });

  if (isPending) {
    return (
      <p
        className="text-[length:var(--nx-fs-secondary)] text-nx-muted"
        data-testid="today-workout-loading"
      >
        Loading today’s workout…
      </p>
    );
  }

  if (session !== null) return <ActiveToday session={session} snapshot={snapshot} />;

  // Nothing saved and the server could not be asked: that is not the server
  // saying nothing is planned, so it must not read as "Nothing planned today".
  if (snapshot === null && liveFailed) return <LoadFailed />;

  return <PlannedToday snapshot={snapshot} completion={completion} />;
}

/**
 * Today's workout could not be read: no copy on this phone and no answer from
 * the server (an error, or its deadline). The retry is the plan refresh the
 * stale-day notice already uses; a copy it commits redraws the card.
 */
function LoadFailed() {
  const { refresh, refreshing } = usePlanRefresh();

  return (
    <section className="nx-box" data-testid="today-workout-load-failed">
      <DayHead title="Today’s workout" />
      <div className="nx-day-body">
        <p role="status">Couldn’t load today’s workout. Check your connection.</p>
        <Button
          size="sm"
          disabled={refreshing}
          data-testid="today-workout-retry"
          onClick={() => void refresh()}
        >
          {refreshing ? "Trying…" : "Try again"}
        </Button>
      </div>
    </section>
  );
}

/**
 * The way back into a workout under way, and the way out of one that was
 * forgotten.
 *
 * A session left open overnight is not "in progress": Today says when it began
 * (with the day when that is not today), how long it has been open, and past
 * twelve hours offers to end or discard it beside Resume. Ending it is the same
 * finish sheet the logger uses, and a discard is the same confirmation, so
 * there is one way to close a workout however it is reached.
 */
function ActiveToday({
  session,
  snapshot,
}: {
  session: SnapshotActiveSessionPayload;
  snapshot: WorkoutSnapshotPayload | null;
}) {
  const router = useRouter();
  const { engine, db } = useSyncEngine();
  const zone = readProfileTimeZone(snapshot);
  // Ticks each minute: the open time printed below and the twelve-hour mark that
  // turns a workout into an unfinished one both move with the clock, not with
  // midnight.
  const now = useProfileNow(zone, { everyMs: 60_000 });

  const forgotten = isForgotten(session.startedAt, now.getTime());
  const open = formatElapsed(elapsedSeconds(session.startedAt, now.getTime()));
  const unit = entryUnitFor(snapshot?.preferences.unitSystem ?? "imperial");
  const nothingLogged = completedSetCount(session) === 0;

  function end(): void {
    // A forgotten workout is the likeliest to end with sets left unticked, so
    // the sheet names the misses here as it does in the logger. Read once on
    // open: nothing can be ticked from Today while the sheet is up.
    const plan = sessionPlanFor(session, snapshot?.todayPlan ?? null);
    const names = new Map(
      (snapshot?.exerciseNames ?? []).map((row) => [row.id, row.name]),
    );
    const misses = missesIfFinished({
      logs: session.exerciseLogs,
      strategyOf: (log) => plannedExerciseFor(plan, log)?.progressionStrategy ?? null,
      performedBefore: (log) =>
        plannedExerciseFor(plan, log)?.previousPerformance != null,
    }).map((miss) => ({
      exerciseId: miss.exerciseId,
      name: names.get(miss.exerciseId) ?? "Unnamed exercise",
      effect: miss.effect,
    }));

    openSheet(
      (close) => (
        <FinishSheet
          session={session}
          records={[]}
          misses={misses}
          unit={unit}
          zone={zone}
          engine={engine}
          db={db}
          close={close}
        />
      ),
      { kind: "center" },
    );
  }

  function discard(): void {
    openSheet(
      (close) => (
        <AbandonConfirm
          session={session}
          engine={engine}
          db={db}
          close={close}
          discard={nothingLogged}
        />
      ),
      { kind: "center" },
    );
  }

  return (
    <section
      className="grid gap-2"
      data-testid="today-workout-active"
      data-forgotten={forgotten}
    >
      <div className="nx-box">
        <DayHead
          title={forgotten ? "Unfinished workout" : "Workout in progress"}
          meta={startedLabel(session.startedAt, now, zone)}
        />
        {forgotten ? (
          <div className="nx-day-body">
            <p data-testid="today-forgotten-note">
              This workout has been open for {open}. Resume it, or end it so today is
              free.
            </p>
          </div>
        ) : null}
      </div>
      <Button
        variant="primary"
        className="nx-go"
        icon="play"
        data-testid="resume-workout"
        onClick={() => router.push("/workout")}
      >
        Resume workout
      </Button>
      {forgotten ? (
        <div className="nx-day-alt">
          <Button icon="flag" data-testid="end-forgotten-workout" onClick={end}>
            End workout
          </Button>
          <Button
            variant="ghost"
            data-testid="discard-forgotten-workout"
            onClick={discard}
          >
            {nothingLogged ? "Discard" : "Abandon"}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/**
 * The planned day, whatever it holds: a workout to start, a rest day, one
 * already done, or nothing yet. Also drawn by the logger when no session is
 * open, so both screens offer the same day the same way.
 *
 * Which of those is `todayCardFor`'s call; this only draws the answer.
 */
export function PlannedToday({
  snapshot,
  completion = null,
}: {
  snapshot: WorkoutSnapshotPayload | null;
  /** From `useActiveSession`: a finish on this phone or the server's word. */
  completion?: TodayCompletion | null;
}) {
  const zone = readProfileTimeZone(snapshot);
  const now = useProfileNow(zone);
  const card = todayCardFor({ snapshot, completion, now });
  const body = <PlannedCard card={card} snapshot={snapshot} now={now} zone={zone} />;

  // A day with nothing to start also offers a workout of the user's own, under
  // the card that says so. Every other day draws exactly the card it did.
  if (!offersFreestyle(card)) return body;
  return (
    <div className="grid gap-2">
      {body}
      <FreestyleStart />
    </div>
  );
}

/** The card for one answer of `todayCardFor`. */
function PlannedCard({
  card,
  snapshot,
  now,
  zone,
}: {
  card: TodayCard;
  snapshot: WorkoutSnapshotPayload | null;
  now: Date;
  zone: string | null;
}) {
  switch (card.kind) {
    case "upcoming":
      return (
        <section className="nx-box" data-testid="today-workout-upcoming">
          <DayHead title={upcomingTitle(card)} />
          <div className="nx-day-body">
            <p>
              {card.followsEarlier
                ? "No planned workout until then. Your new plan is ready to look over."
                : "Nothing to log until then. Your plan is ready to look over."}
            </p>
            <OnlineOnlyLink
              href="/plan"
              className="nx-link"
              data-testid="today-plan-link"
            >
              View your plan
            </OnlineOnlyLink>
          </div>
        </section>
      );

    case "ended-cycle":
      return <EndedCycleNote endsOn={card.endsOn} />;

    case "draft":
      // The editor's own Start does the saving and activating, so this only
      // says what is waiting and opens it; a second way to start a plan would
      // be a second path through the same validation.
      return (
        <section className="nx-box" data-testid="today-workout-draft">
          <DayHead title="Your plan is not started yet" />
          <div className="nx-day-body">
            <p data-testid="today-draft-summary">
              {[
                card.draft.goal ?? "Training cycle",
                formatDateRange(card.draft.startsOn, card.draft.endsOn),
                `${String(card.draft.dayCount)} ${card.draft.dayCount === 1 ? "day" : "days"}`,
              ].join(" · ")}
            </p>
            <p>Start it and today’s workout shows up here.</p>
            <OnlineOnlyLink
              href={`/plan/${card.draft.id}`}
              className="nx-link"
              data-testid="today-draft-link"
            >
              Review and start
            </OnlineOnlyLink>
          </div>
        </section>
      );

    case "none":
      return (
        <section className="nx-box" data-testid="today-workout-none">
          <DayHead title="Nothing planned today" />
          <div className="nx-day-body">
            <p>Build a cycle and today’s workout shows up here.</p>
            <OnlineOnlyLink
              href="/plan"
              className="nx-link"
              data-testid="today-plan-link"
            >
              Plan a cycle
            </OnlineOnlyLink>
          </div>
        </section>
      );

    case "stale-day":
      return card.startable ? (
        <PlannedDay today={card.plan} snapshot={snapshot} now={now} />
      ) : (
        <StaleDayOnly card={card} now={now} zone={zone} />
      );

    case "moved-done":
      return (
        <section className="nx-box" data-testid="today-workout-completed">
          <DayHead title={`${card.plan.name ?? "Workout"} completed`} />
          <div className="nx-day-body">
            <p>
              Your recovered workout is saved. You do not need to repeat it on its moved
              date.
            </p>
            <OnlineOnlyLink
              href={`/history/${card.plan.completedSessionId ?? ""}`}
              className="nx-link"
            >
              View workout
            </OnlineOnlyLink>
          </div>
        </section>
      );

    case "done":
      return (
        <DoneToday
          plan={card.plan}
          completion={card.completion}
          snapshot={snapshot}
          zone={zone}
        />
      );

    case "catch-up":
      return (
        <div className="grid gap-2">
          <CatchUpCard
            cycleId={card.plan.cycleId}
            revision={card.plan.planRevision ?? 0}
            missed={card.missed}
            todayIsRest={card.plan.isRest}
          />
          {/*
            The missed day's offer stands between the page title and today's
            box, so the box keeps its own name; without it, it reads as the
            missed workout's exercises.
          */}
          <DayTitledByPage.Provider value={null}>
            {card.plan.isRest ? (
              <RestDay />
            ) : (
              <PlannedDay today={card.plan} snapshot={snapshot} now={now} />
            )}
          </DayTitledByPage.Provider>
        </div>
      );

    case "rest":
      return <RestDay />;

    case "start":
      return <PlannedDay today={card.plan} snapshot={snapshot} now={now} />;
  }
}

/** Today when it is a rest day. */
function RestDay() {
  return (
    <section className="nx-box" data-testid="today-workout-rest">
      <DayHead title="Rest day" />
      <div className="nx-day-body">
        <p>Nothing to log. Recovery is part of the cycle.</p>
      </div>
    </section>
  );
}

/**
 * The plan when today is a workout to start, and null for every other day:
 * nothing planned, a cycle not begun, a day already done, a rest day. The
 * logger's Start tab asks this before drawing its own layout of the day, so
 * both screens agree on which days are startable.
 *
 * A plan saved for another day is still startable — offline it is all there
 * is — and the screen that starts it says which date it will be logged
 * against.
 */
export function startablePlan(
  snapshot: WorkoutSnapshotPayload | null,
  completion: TodayCompletion | null = null,
  now: Date = new Date(),
): SnapshotTodayPlanPayload | null {
  const card: TodayCard = todayCardFor({ snapshot, completion, now });
  if (card.kind === "start") return card.plan;
  if (card.kind === "catch-up") return card.plan.isRest ? null : card.plan;
  if (card.kind === "stale-day" && card.startable) return card.plan;
  return null;
}

/**
 * The day is done: the workout is finished and saved, and a second go at it is
 * a deliberate choice rather than the first button on the screen. One tap on
 * "Repeat Push" starts the whole day again, so the button names what it
 * repeats, and it says so to the server, which refuses an unasked-for repeat.
 */
function DoneToday({
  plan,
  completion,
  snapshot,
  zone,
}: {
  plan: SnapshotTodayPlanPayload;
  completion: TodayCompletion;
  snapshot: WorkoutSnapshotPayload | null;
  zone: string | null;
}) {
  const { start, starting, error } = useStartToday(
    plan,
    snapshot?.exerciseNames ?? [],
    { repeat: true, zone },
  );
  const unreachable = useServerUnreachable();
  const holdId = useId();
  // The repeat is built from this phone's copy of the plan, which only learns
  // of the workout just finished once the finish has reached the server and
  // the refresh after it has landed. Started before that, its "Last" would be
  // the workout before. Online that is a moment's wait. Offline it would be a
  // wait for a connection, and logging offline never waits for one, so there
  // the repeat starts from the copy the phone has. Only a finish still on
  // this phone holds it: once the server's copy says the day is done, that
  // copy already knows the workout, whatever a later refresh does.
  const held = !unreachable && completion.queued;

  return (
    <section className="grid gap-2" data-testid="today-workout-done">
      <div className="nx-box">
        <DayHead title="Done today" meta={plan.name ?? "Workout"} />
        <div className="nx-day-body">
          <p>
            Finished at {clockLabel(completion.endedAt, zone)}.
            {completion.queued
              ? " Saved on this phone; it appears in History once it syncs."
              : ""}
          </p>
          {completion.queued ? null : (
            <OnlineOnlyLink
              href={`/history/${completion.sessionId}`}
              className="nx-link"
              data-testid="today-done-view"
            >
              View workout
            </OnlineOnlyLink>
          )}
        </div>
      </div>
      <Button
        icon="play"
        disabled={starting || held}
        aria-describedby={held ? holdId : undefined}
        data-testid="start-another"
        onClick={() => void start()}
      >
        {starting ? "Starting…" : `Repeat ${plan.name ?? "workout"}`}
      </Button>
      {held ? (
        <p
          id={holdId}
          className="text-[length:var(--nx-fs-secondary)] text-nx-muted"
          data-testid="start-another-held"
        >
          Saving this workout first, so the repeat starts from it.
        </p>
      ) : null}
      {error === null ? null : (
        <p className="nx-field-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * The cycle ran out and nobody has reviewed it. Online, Today's own card
 * (`EndedCycleCard`) takes this slot with the review; this is what remains
 * when the cycle list cannot be read, which is exactly when the plain "nothing
 * planned" would be wrong. The review is on Plan, which does not open
 * offline, so the link to it goes whenever the server is out of reach by
 * either signal Today's other links use.
 */
function EndedCycleNote({ endsOn }: { endsOn: string }) {
  const offline = useServerUnreachable();

  return (
    <section className="nx-box" data-testid="today-workout-ended-cycle">
      <DayHead title="Your cycle has ended" meta={`Last day ${dayDate(endsOn, 0)}`} />
      <div className="nx-day-body">
        <p>
          {offline
            ? "Reviewing it needs a connection. Open the app online to review it and plan the next one."
            : "Review it to plan the next one."}
        </p>
        {offline ? null : (
          <Link href="/plan" className="nx-link" data-testid="today-ended-cycle-link">
            Open Plan
          </Link>
        )}
      </div>
    </section>
  );
}

/**
 * A saved plan for another day that is not a workout to start: a rest day, or
 * a day already done, claimed for a date that is not today. Nothing on it
 * describes today, so it says so and offers the refresh that fixes it.
 */
function StaleDayOnly({
  card,
  now,
  zone,
}: {
  card: Extract<TodayCard, { kind: "stale-day" }>;
  now: Date;
  zone: string | null;
}) {
  const { refresh, refreshing, confirmed } = usePlanRefresh({ auto: true, zone });
  return (
    <section className="nx-box" data-testid="today-workout-stale">
      <DayHead title="Old plan" />
      <div className="nx-day-body">
        <StaleDayNotice
          planDate={card.planDate}
          now={now}
          zone={zone}
          refreshing={refreshing}
          refresh={refresh}
          gated={!confirmed}
          clockDisagrees={confirmed}
        />
      </div>
    </section>
  );
}

/**
 * Says the plan on screen is for another day, and what Start will do about
 * it: wait for a refresh while the server is reachable, or log against that
 * date when it is not.
 */
export function StaleDayNotice({
  planDate,
  now,
  zone,
  refreshing,
  refresh,
  gated,
  clockDisagrees = false,
}: {
  planDate: string;
  now: Date;
  zone: string | null;
  refreshing: boolean;
  refresh: () => Promise<void>;
  gated: boolean;
  /** The server confirmed this plan as today's; this phone's date is the one off. */
  clockDisagrees?: boolean;
}) {
  const yesterday = planDate === shiftDate(profileToday(zone, now), -1);
  const label = planDateLabel(planDate);

  return (
    <div className="nx-day-note" role="status" data-testid="today-stale-day">
      <p>
        <b>{yesterday ? "Yesterday’s plan" : `Plan for ${label}`}.</b>{" "}
        {clockDisagrees
          ? `The server says this is today’s plan, so this phone’s date looks off. Start will log this workout on ${label}.`
          : gated
            ? "Refresh to get today’s workout."
            : `Can’t reach the server, so Start will log this workout on ${label}.`}
      </p>
      <Button
        size="sm"
        disabled={refreshing}
        data-testid="refresh-plan"
        onClick={() => void refresh()}
      >
        {refreshing ? "Refreshing…" : "Refresh"}
      </Button>
    </div>
  );
}

/** "Fri, Oct 16": a plan's date, which is a calendar date and no instant. */
function planDateLabel(planDate: string): string {
  return new Date(`${planDate}T12:00:00Z`).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** A day to start, as Today's compact box: folded when long, Start under it. */
function PlannedDay({
  today,
  snapshot,
  now,
}: {
  today: SnapshotTodayPlanPayload;
  snapshot: WorkoutSnapshotPayload | null;
  now: Date;
}) {
  const exerciseNames = snapshot?.exerciseNames ?? [];
  const zone = readProfileTimeZone(snapshot);
  const startToday = useStartToday(today, exerciseNames, { zone });
  const {
    start,
    starting,
    error,
    stalePlan,
    refreshing,
    refresh,
    gated,
    checking,
    clockDisagrees,
  } = startToday;
  const [listOpen, setListOpen] = useState(false);
  const firstRevealed = useRef<HTMLButtonElement>(null);

  // The "N more" button leaves the page as it opens; focus goes to the first
  // row it revealed, so a keyboard or screen reader carries on from there
  // instead of starting over at the top.
  useEffect(() => {
    if (listOpen) firstRevealed.current?.focus();
  }, [listOpen]);

  const unit = entryUnitFor(snapshot?.preferences.unitSystem ?? "imperial");
  const exercises = orderedExercises(today);
  const exerciseCount = exercises.length;
  const meta = dayMeta(today);

  // A long day folds to its first few rows so the way in stays on the first
  // screen; the rest is one tap away, and all of it is in the logger.
  const folded = !listOpen && exerciseCount > FOLD_AFTER + 1;
  const shown = folded ? exercises.slice(0, FOLD_AFTER) : exercises;
  const hidden = exercises.slice(FOLD_AFTER);
  const hiddenSets = hidden.reduce((sum, exercise) => sum + (exercise.sets ?? 1), 0);

  return (
    <section className="grid gap-2" data-testid="today-workout">
      <div className="nx-box">
        <DayHead title={workoutName(today.name)} meta={meta} />
        <ul className="nx-daylist" data-testid="today-exercise-list">
          {shown.map((exercise, index) => {
            const name = exerciseName(exercise, exerciseNames);
            const target = openingTarget(exercise, exerciseNames, unit);
            const spoken = openingTarget(exercise, exerciseNames, unit, "spoken");
            const revealed = listOpen && index === FOLD_AFTER;
            // A row opens the exercise before anything starts: the one place
            // Today shows what a movement looks like and what it did last time.
            const preview = (): void => {
              openExercisePreview({
                exercise,
                exerciseNames,
                name,
                target,
                spoken,
                unit,
              });
            };
            return (
              <li key={exercise.id}>
                <button
                  type="button"
                  className="nx-daylist-row"
                  ref={revealed ? firstRevealed : undefined}
                  data-testid={`today-exercise-${exercise.id}`}
                  onClick={preview}
                >
                  <span className="nx-daylist-name">{name}</span>
                  <TargetText
                    className="nx-daylist-what tabular-nums"
                    text={target}
                    spoken={spoken}
                  />
                  <Icon name="chevronRight" />
                </button>
              </li>
            );
          })}
          {folded ? (
            <li>
              <button
                type="button"
                className="nx-daylist-more"
                aria-expanded="false"
                onClick={() => setListOpen(true)}
              >
                <span className="nx-daylist-name">{hidden.length} more</span>
                <span className="nx-daylist-what tabular-nums">
                  {hiddenSets} {hiddenSets === 1 ? "set" : "sets"}
                </span>
              </button>
            </li>
          ) : null}
        </ul>
        {today.notes ? <p className="nx-day-note">{today.notes}</p> : null}
        {stalePlan === null ? null : (
          <StaleDayNotice
            planDate={stalePlan}
            now={now}
            zone={zone}
            refreshing={refreshing}
            refresh={refresh}
            gated={gated}
            clockDisagrees={clockDisagrees}
          />
        )}
      </div>

      <Button
        variant="primary"
        className="nx-go"
        icon="play"
        disabled={starting || gated}
        data-testid="start-workout"
        onClick={() => void start()}
      >
        {starting ? "Starting…" : startLabel(stalePlan, gated, checking)}
      </Button>

      <div className="nx-day-alt">
        <WorkoutDurationControl
          plan={today}
          exerciseNames={exerciseNames}
          startToday={startToday}
        />
        <RestTodayControl plan={today} />
      </div>

      {error === null ? null : (
        <p className="nx-field-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * The start button's words: plain, waiting on the server's word about the day,
 * or naming the date a stale plan will log on.
 */
export function startLabel(
  stalePlan: string | null,
  gated: boolean,
  checking = false,
): string {
  if (checking) return "Checking today’s plan…";
  if (stalePlan === null || gated) return "Start workout";
  return `Start workout (${planDateLabel(stalePlan)})`;
}

/** Rows a long day shows before folding the rest into one "N more" row. */
const FOLD_AFTER = 3;

/**
 * The day's exercises by the plan's own position, not array order: position
 * is what the server stores, and both screens that draw the day list it.
 */
export function orderedExercises(plan: SnapshotTodayPlanPayload): PlannedExercise[] {
  return [...plan.plannedExercises].sort((a, b) => a.position - b.position);
}

/** "~53 min · 6 exercises · 19 sets": the day's size in one line. */
export function dayMeta(plan: SnapshotTodayPlanPayload): string {
  const exerciseCount = plan.plannedExercises.length;
  const setCount = plan.plannedExercises.reduce(
    (sum, exercise) => sum + (exercise.sets ?? 1),
    0,
  );
  return [
    plan.estimatedMinutes === null ? null : `~${String(plan.estimatedMinutes)} min`,
    `${String(exerciseCount)} ${exerciseCount === 1 ? "exercise" : "exercises"}`,
    `${String(setCount)} ${setCount === 1 ? "set" : "sets"}`,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}

/** Opens a planned exercise's preview sheet, before anything has started. */
export function openExercisePreview({
  exercise,
  exerciseNames,
  name,
  target,
  spoken,
  unit,
}: {
  exercise: PlannedExercise;
  exerciseNames: WorkoutSnapshotPayload["exerciseNames"];
  name: string;
  target: string;
  spoken: string;
  unit: "kg" | "lb";
}): void {
  const row = exerciseNames.find((entry) => entry.id === exercise.exerciseId) ?? null;
  openSheet((close) => (
    <ExercisePreview
      exercise={exercise}
      row={row}
      name={name}
      target={target}
      spoken={spoken}
      unit={unit}
      close={close}
    />
  ));
}

/**
 * The page title the card sits under, when that title already names the day.
 *
 * Today leads with the day's workout as its `h1`, so a card heading saying the
 * same words straight below it is said twice. Today provides its title here;
 * the logger, which draws the same card under its own title, does not, and
 * neither does anything Today draws between its title and the box. The two
 * are compared trimmed, as the title shows a name.
 */
export const DayTitledByPage = createContext<string | null>(null);

/**
 * A day box's header: what the day is, and its size or place in the cycle.
 * Under a page title that already says what the day is, only the size line is
 * left, and nothing at all when there is none.
 */
function DayHead({ title, meta }: { title: string; meta?: string }) {
  if (useContext(DayTitledByPage)?.trim() === title.trim()) {
    return meta === undefined ? null : (
      <p className="nx-box-head nx-day-head">
        <span className="nx-day-meta" data-testid="day-meta">
          {meta}
        </span>
      </p>
    );
  }
  return (
    <h2 className="nx-box-head nx-day-head">
      <span className="nx-day-name">{title}</span>
      {meta === undefined ? null : (
        <span className="nx-day-meta" data-testid="day-meta">
          {meta}
        </span>
      )}
    </h2>
  );
}

export function exerciseName(
  exercise: PlannedExercise,
  names: WorkoutSnapshotPayload["exerciseNames"],
): string {
  return (
    names.find((row) => row.id === exercise.exerciseId)?.name ?? "Unnamed exercise"
  );
}

/**
 * The target a planned exercise opens with today, as Today's list, the
 * briefing and the logger's header all write it: the sets the logger starts
 * on (the engine's target where it set one, else the plan's), the plan's rep
 * range while the reps are still its start, a tempo every working set shares,
 * and "each side" for one-sided work. The plan row's own line, with any shared
 * tempo, when no working set names a number, and "" when the plan names
 * nothing at all.
 */
export function openingTarget(
  exercise: PlannedExercise,
  exerciseNames: WorkoutSnapshotPayload["exerciseNames"],
  unit: "kg" | "lb",
  form: TargetForm = "compact",
): string {
  const side = exerciseNames.find((row) => row.id === exercise.exerciseId)?.laterality;
  const sets = openingTargets(exercise, side);
  // A tempo belongs to counted reps, as in the logger's header. With warm-ups
  // only, the plan row's line below says the sets, the reps and the tempo.
  const tempo = sets.some((set) => !set.isWarmup && set.values.reps != null)
    ? sharedTempo(exercise.plannedSets)
    : null;
  return (
    targetLine({ sets }, unit, planRepRange(exercise), form, tempo) ??
    formatTarget(
      plannedTarget(exercise, unit, { eachSide: sidesFor(side).length === 2 }),
      unit,
      form,
    ) ??
    ""
  );
}
