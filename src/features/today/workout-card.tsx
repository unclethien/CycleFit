/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Home.jsx, the today row and its Start / Resume / rest
 * states), licensed AGPL-3.0-or-later; see NOTICE.md. Adapted: the routine is
 * CycleFit's planned day from the offline snapshot, the row is a real button,
 * and starting writes `start_session` to the queue before it navigates.
 */
"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type CSSProperties } from "react";

import { Icon } from "@/components/icon";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { RestTodayControl } from "@/features/today/rest-today-control";
import { WorkoutDurationControl } from "@/features/today/workout-duration-control";
import { useActiveSession } from "@/features/workouts/use-active-session";
import { startWorkout } from "@/features/workouts/start-workout";
import { dayDate } from "@/lib/cycles/describe";
import { CYCLE_DAY_COUNT } from "@/lib/cycles/plan-input";
import type {
  SnapshotTodayPlanPayload,
  WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";

/**
 * Today's workout (PRODUCT_SPEC §14).
 *
 * Renders from the Dexie snapshot before the network is consulted
 * (FRONTEND_DATA_ARCHITECTURE.md §1) — this is the screen a force-quit into
 * airplane mode opens onto, so what it shows must never depend on a request.
 */

const IN_PROGRESS_TILE: CSSProperties = { background: "var(--orange)" };
const REST_TILE: CSSProperties = {
  background: "var(--surface-3)",
  color: "var(--label-2)",
};

export function WorkoutCard() {
  const router = useRouter();
  const { session, snapshot, isPending } = useActiveSession();

  if (isPending) {
    return (
      <section className="card" data-testid="today-workout-loading">
        <h2>Today</h2>
        <p className="muted">Loading today’s workout…</p>
      </section>
    );
  }

  // A session already under way outranks the plan: resuming is what a refresh
  // or a force-quit mid-workout has to land on.
  if (session) {
    return (
      <section className="card" data-testid="today-workout-active">
        <h2>Started {formatStartedAt(session.startedAt)}</h2>
        <button
          type="button"
          className="today-row"
          style={{ marginTop: 0 }}
          onClick={() => router.push("/workout")}
          data-testid="resume-workout"
        >
          <span className="row" style={{ gap: 9, minWidth: 0 }}>
            <span className="lrow-i" style={IN_PROGRESS_TILE}>
              <Icon name="timer" />
            </span>
            <span style={{ minWidth: 0 }}>
              <span className="lbl2">Today</span>
              <span className="ttl">Workout in progress</span>
            </span>
          </span>
          <span className="tag warn">Resume</span>
        </button>
      </section>
    );
  }

  return <PlannedToday snapshot={snapshot} />;
}

/**
 * Today's plan and the durable Start that begins it.
 *
 * Split from the card above so the logger's idle route can draw the same
 * surface without asking the same question twice. A second `useActiveSession`
 * under a branch that is itself gated on that hook's `isPending` does not
 * settle: mounting it subscribes another observer to the live-snapshot query,
 * an errored query with no data refetches on subscribe and goes back to
 * `pending`, and the parent's loading branch then unmounts the component that
 * caused it — round and round. One consumer per tree; the surface takes the
 * snapshot it renders from as a prop.
 */
export function PlannedToday({
  snapshot,
}: {
  snapshot: WorkoutSnapshotPayload | null;
}) {
  const router = useRouter();
  const { engine, db } = useSyncEngine();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const plan = snapshot?.todayPlan ?? null;
  const upcoming = snapshot?.preferences.upcomingCycleStartsOn ?? null;

  /*
   * A cycle written to begin later. Saying "nothing planned" here would read as
   * a fault and offer to plan again — over a plan that already exists.
   */
  if (plan === null && upcoming !== null) {
    return (
      <section className="card" data-testid="today-workout-upcoming">
        <div className="empty" style={{ padding: "18px 8px 16px" }}>
          <div className="ico">
            <Icon name="calendar" />
          </div>
          Your first cycle starts {dayDate(upcoming, 0)}
          <div className="muted small" style={{ marginTop: 4 }}>
            Nothing to log until then. Your plan is ready to look over.
          </div>
        </div>
        <Link href="/plan" className="btn" data-testid="today-plan-link">
          <span>View your plan</span>
        </Link>
      </section>
    );
  }

  if (plan === null) {
    return (
      <section className="card" data-testid="today-workout-none">
        <div className="empty" style={{ padding: "18px 8px 16px" }}>
          <div className="ico">
            <Icon name="calendar" />
          </div>
          Nothing planned today
          <div className="muted small" style={{ marginTop: 4 }}>
            Build a fourteen-day cycle and today’s workout shows up here.
          </div>
        </div>
        <Link href="/plan" className="btn primary" data-testid="today-plan-link">
          <Icon name="plus" />
          <span>Plan a cycle</span>
        </Link>
      </section>
    );
  }

  if (plan.completedSessionId) {
    return (
      <section className="card" data-testid="today-workout-completed">
        <h2>{plan.name ?? "Workout"} completed</h2>
        <p className="muted small">
          Your recovered workout is saved. You do not need to repeat it on its moved
          date.
        </p>
        <Link href={`/history/${plan.completedSessionId}`} className="btn">
          View workout
        </Link>
      </section>
    );
  }

  if (plan.isRest) {
    return (
      <section className="card" data-testid="today-workout-rest">
        <h2>
          Day {plan.dayOffset + 1} of {CYCLE_DAY_COUNT}
        </h2>
        <div className="today-row" style={{ marginTop: 0 }}>
          <span className="row" style={{ gap: 9, minWidth: 0 }}>
            <span className="lrow-i" style={REST_TILE}>
              <Icon name="moon" />
            </span>
            <span style={{ minWidth: 0 }}>
              <span className="lbl2">Today</span>
              <span className="ttl">Rest day</span>
            </span>
          </span>
        </div>
        <p className="muted small" style={{ marginTop: 10 }}>
          Nothing to log. Recovery is part of the cycle.
        </p>
      </section>
    );
  }

  async function start(): Promise<void> {
    if (db === null) {
      setError("This device cannot start a workout offline.");
      return;
    }

    setStarting(true);
    setError(null);

    try {
      await startWorkout(db, plan as SnapshotTodayPlanPayload, {
        exerciseNames: snapshot?.exerciseNames ?? [],
      });
    } catch {
      setStarting(false);
      setError("This device could not start the workout. Nothing was recorded.");
      return;
    }

    // Same order the check-in uses: refresh the engine's view of the queue
    // before anything claims a state, then nudge the drain without waiting on
    // it — the write is already durable.
    await engine?.refreshState();
    void engine?.triggerDrain();

    router.push("/workout");
  }

  const count = plan.plannedExercises.length;

  return (
    <section className="card" data-testid="today-workout">
      <h2>
        Day {plan.dayOffset + 1} of {CYCLE_DAY_COUNT} · {count}{" "}
        {count === 1 ? "exercise" : "exercises"}
        {plan.estimatedMinutes === null ? "" : ` · ~${plan.estimatedMinutes} min`}
      </h2>

      <ul className="plan-list" data-testid="today-exercise-list">
        {[...plan.plannedExercises]
          .sort((a, b) => a.position - b.position)
          .map((planned) => (
            <li key={planned.id}>
              <span>{exerciseName(snapshot, planned.exerciseId)}</span>
              <span className="ss">{setsAndReps(planned)}</span>
            </li>
          ))}
      </ul>

      {plan.notes === null ? null : (
        <p className="muted small" style={{ marginTop: 10 }}>
          {plan.notes}
        </p>
      )}

      <button
        type="button"
        className="today-row"
        onClick={() => void start()}
        disabled={starting}
        data-testid="start-workout"
      >
        <span className="row" style={{ gap: 9, minWidth: 0 }}>
          <span className="lrow-i">
            <Icon name="dumbbell" />
          </span>
          <span style={{ minWidth: 0 }}>
            <span className="lbl2">Today</span>
            <span className="ttl">{plan.name ?? "Today’s workout"}</span>
          </span>
        </span>
        <span className="tag acc">{starting ? "Starting…" : "Start"}</span>
      </button>

      {/*
        Below Start and above the plan controls: a shorter version of TODAY is
        a way of doing the workout, not a change to the cycle, and the order on
        screen is what says so.
      */}
      <WorkoutDurationControl
        plan={plan}
        exerciseNames={snapshot?.exerciseNames ?? []}
      />

      <RestTodayControl plan={plan} />

      {error === null ? null : (
        <span className="alert" role="alert">
          {error}
        </span>
      )}
    </section>
  );
}

/**
 * The snapshot carries names only for the exercises it references, not the
 * catalog (§2) — so a missing one means a torn cache, not an unknown exercise,
 * and saying so beats rendering a blank row.
 */
function exerciseName(
  snapshot: { exerciseNames: { id: string; name: string }[] } | null,
  exerciseId: string,
): string {
  return (
    snapshot?.exerciseNames.find((row) => row.id === exerciseId)?.name ??
    "Unnamed exercise"
  );
}

function setsAndReps(
  planned: SnapshotTodayPlanPayload["plannedExercises"][number],
): string {
  const sets = planned.sets ?? 1;

  if (planned.repMin === null && planned.repMax === null) return `${sets} sets`;
  if (planned.repMax === null || planned.repMin === planned.repMax) {
    return `${sets} × ${planned.repMin ?? planned.repMax}`;
  }

  return `${sets} × ${planned.repMin}-${planned.repMax}`;
}

function formatStartedAt(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}
