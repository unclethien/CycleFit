/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/sheets.jsx `WorkoutDetail` — the title over a dot-joined meta
 * line, and one block per exercise with the name above what was performed),
 * licensed AGPL-3.0-or-later; see NOTICE.md.
 *
 * Adapted: a server-rendered route rather than a sheet, with no delete button
 * because CycleFit never rewrites a finished workout; and each exercise gets an
 * inset group listing every set rather than one joined line, because the sets
 * that were NOT performed have to be visible and openGym's format has nowhere
 * to put them.
 */
import Link from "next/link";

import { Row, Section } from "@/components/controls";
import { Icon } from "@/components/icon";
import {
  deferredSlotIdsOf,
  timeBudgetOf,
} from "@/domain/workouts/session-start-context";
import { entryUnitFor } from "@/lib/workouts/load-units";
import {
  formatSessionDate,
  formatSessionDuration,
  formatSessionTime,
  statusLabel,
} from "@/lib/workouts/session-display";
import { summarizeSet } from "@/lib/workouts/set-summary";
import type { SessionDetail } from "@/server/repositories/session-history";

/**
 * `/history/[sessionId]` — one workout as it was performed (§27 journey 14).
 *
 * Read-only, and that is a product rule rather than a missing feature. §17 says
 * history is never silently modified, and there is no operation for editing a
 * finished session — the substitution notice in the logger exists precisely
 * because the one thing that DOES rewrite history is the user's own deliberate
 * act, announced at the time.
 *
 * Every set is shown, including the ones never completed. A plan asked for five
 * and three were done, and the two blanks are the most informative thing on the
 * screen: they are the difference between a workout that was finished and one
 * that was cut short, which the set count alone cannot say.
 */

export function SessionDetailScreen({
  session,
  unitSystem,
}: {
  session: SessionDetail;
  unitSystem: "imperial" | "metric";
}) {
  const unit = entryUnitFor(unitSystem);
  const duration = formatSessionDuration(session.startedAt, session.completedAt);

  const timeBudget = timeBudgetOf(session.startContext);
  const deferredIds = new Set(deferredSlotIdsOf(session.startContext));
  const deferredSlots =
    session.startContext?.baseSlots.filter((slot) => deferredIds.has(slot.id)) ?? [];

  const meta = [
    formatSessionDate(session.startedAt, session.timezone),
    formatSessionTime(session.startedAt, session.timezone),
    statusLabel(session.status),
    ...(duration === null ? [] : [duration]),
  ].join(" · ");

  return (
    <main className="page">
      <div className="hdr back">
        {/*
          Back to the History segment rather than to `/history`, which is now a
          redirect: a back button that bounces through a redirect is a back
          button that can be seen doing it.
        */}
        <Link
          href="/stats?tab=history"
          className="iconbtn"
          aria-label="Back to history"
          data-testid="detail-history-link"
        >
          <Icon name="chevronLeft" />
        </Link>
        <div className="grow">
          <h1>{session.dayName ?? "Unplanned workout"}</h1>
          <div className="sub" data-testid="detail-meta">
            {meta}
          </div>
        </div>
      </div>

      {/*
        Both scales, when they were answered. `finish_session` may have
        overwritten what `start_session` recorded, or left it — either way the
        column holds one answer and this reports it without claiming when it was
        given, because the row does not say.
      */}
      {session.energy === null && session.soreness === null ? null : (
        <div className="detail-tags" data-testid="detail-scales">
          {session.energy === null ? null : (
            <span className="tag">Energy {session.energy}/5</span>
          )}
          {session.soreness === null ? null : (
            <span className="tag">Soreness {session.soreness}/5</span>
          )}
        </div>
      )}

      {session.notes === null ? null : (
        <p className="sect-note" data-testid="detail-notes">
          {session.notes}
        </p>
      )}

      {/*
        A workout that was deliberately shortened, said before the exercises
        rather than after them.

        Without this the history of such a session is a plan with blocks
        missing, which reads as work abandoned — and the deferred exercises have
        no logs at all, so there is nothing further down the page for them to be
        listed among. The names come from the frozen context, which is the only
        record of what the day originally asked for.
      */}
      {timeBudget === null ? null : (
        <div data-testid="detail-time-budget">
          <div className="detail-tags">
            <span className="tag">Shortened to {timeBudget.budgetMinutes} min</span>
          </div>
          <p className="sect-note">
            {`You asked for ${String(timeBudget.budgetMinutes)} minutes. About ${String(timeBudget.acceptedEstimatedMinutes)} min of work was accepted from a day estimated at ${String(timeBudget.baseEstimatedMinutes)} min.`}
          </p>
          {deferredSlots.length === 0 ? null : (
            <Section title="Deferred" testId="detail-deferred">
              {deferredSlots.map((slot) => (
                <Row
                  key={slot.id}
                  testId={`detail-deferred-${slot.id}`}
                  icon="clock"
                  title={slot.name}
                  value={`${String(slot.workingSets.length)} sets`}
                />
              ))}
            </Section>
          )}
        </div>
      )}

      {session.exercises.length === 0 ? (
        <div className="empty" data-testid="detail-empty">
          <div className="ico">
            <Icon name="dumbbell" />
          </div>
          Nothing was logged in this workout.
        </div>
      ) : (
        <div data-testid="detail-exercise-list">
          {session.exercises.map((exercise) => (
            <Section
              key={exercise.id}
              testId={`detail-exercise-${exercise.id}`}
              {...(exercise.notes === null ? {} : { footer: exercise.notes })}
            >
              <Row
                icon="dumbbell"
                title={
                  <span data-testid={`detail-name-${exercise.id}`}>
                    {exercise.name}
                  </span>
                }
                /*
                  Said on the row, because a substituted exercise keeps the plan
                  slot it replaced — so without this the workout reads as though
                  the plan had asked for whatever was actually performed.
                */
                {...(exercise.substituted
                  ? {
                      subtitle: (
                        <span data-testid={`detail-substituted-${exercise.id}`}>
                          Substituted
                          {exercise.substitutionReason
                            ? ` — ${exercise.substitutionReason}`
                            : ""}
                        </span>
                      ),
                    }
                  : {})}
              >
                {exercise.painFlag ? (
                  <span
                    className="tag warn"
                    data-testid={`detail-pain-${exercise.id}`}
                    aria-label="Pain flagged"
                  >
                    <Icon name="info" aria-hidden="true" />
                    Pain
                  </span>
                ) : null}
              </Row>

              <p
                className="sect-note"
                data-testid={`detail-target-provenance-${exercise.id}`}
              >
                {exercise.targetSnapshot
                  ? exercise.targetSnapshot.exerciseId !== exercise.exerciseId
                    ? "Targets inherited from the original exercise; not grading the replacement."
                    : "Targets captured at workout start. Completed values are shown separately."
                  : "Historical targets unknown — this workout did not capture its prescription."}
              </p>
              {exercise.targetSnapshot?.sets.map((target) => (
                <Row
                  key={`target-${target.setNumber}-${target.side}`}
                  testId={`detail-target-${exercise.id}-${target.setNumber}-${target.side}`}
                  title={`Target ${target.isWarmup ? "warm-up" : `set ${target.setNumber}`}`}
                  value={summarizeSet(
                    {
                      ...target.values,
                      side: target.side,
                      isWarmup: target.isWarmup,
                      bodyweightKg: null,
                      loadKg: target.values.loadKg?.toString() ?? null,
                      addedLoadKg: target.values.addedLoadKg?.toString() ?? null,
                      assistedLoadKg: target.values.assistedLoadKg?.toString() ?? null,
                      distanceM: target.values.distanceM?.toString() ?? null,
                      speedKmh: target.values.speedKmh?.toString() ?? null,
                      inclinePct: target.values.inclinePct?.toString() ?? null,
                      rpe: target.values.rpe?.toString() ?? null,
                      effortScale:
                        target.values.rir !== null
                          ? "rir"
                          : target.values.rpe !== null
                            ? "rpe"
                            : null,
                    },
                    unit,
                  )}
                  subtitle={
                    [
                      ...new Set(
                        Object.values(target.sources).filter(
                          (source) => source !== "unknown",
                        ),
                      ),
                    ].join(" · ") || "Unknown values"
                  }
                />
              ))}

              {/*
                A unilateral pair shares one set number, so both rows carry the
                same label — the side that tells them apart is in the summary,
                which is where `summarizeSet` puts it.
              */}
              {exercise.sets.map((set) => (
                <Row
                  key={set.id}
                  testId={`detail-set-${set.id}`}
                  title={
                    <span className="muted">
                      {set.isWarmup ? "Warm-up" : `Set ${String(set.setNumber)}`}
                    </span>
                  }
                  value={
                    set.completed ? (
                      summarizeSet(set, unit)
                    ) : (
                      <span className="dim">not logged</span>
                    )
                  }
                />
              ))}
            </Section>
          ))}
        </div>
      )}
    </main>
  );
}
