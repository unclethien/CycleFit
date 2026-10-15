import Link from "next/link";
import { Fragment } from "react";

import { Icon, type IconName } from "@/components/icon";
import { Row } from "@/components/nx";
import { CoachEntry } from "@/features/coach/coach-entry";
import { GenerateFirstCycleButton } from "@/features/cycles/generate-first-cycle-button";
import { formatDateRange } from "@/lib/cycles/describe";
import { CYCLE_DAY_COUNT, WEEK_DAY_COUNT } from "@/lib/cycles/plan-input";
import { TRAINING_CYCLE_SOURCE_LABELS } from "@/lib/cycles/labels";
import type { CycleSummary } from "@/server/repositories/cycle-editor";

type Status = CycleSummary["status"];
/** Where a cycle stands: its status, plus an active cycle whose days are over. */
type Stage = Status | "ended";

/**
 * `/plan`: every cycle this user has, as boxes of rows by where each one
 * stands. The live cycle reads blue, the world's "now"; a finished one reads
 * green, work done; drafts and archived ones stay neutral. An active cycle
 * whose days are over is no longer "now": it reads Finished, and reviewing it is
 * the screen's one primary action, because the next cycle is built from it.
 *
 * A Server Component. The logger never reads its plan from here (it has the
 * offline snapshot), so a client fetch would only add a round-trip.
 */
export function CycleList({
  cycles,
  coachName,
  aiEnabled = false,
  today,
}: {
  cycles: CycleSummary[];
  /** The reader's date in their own time zone: it decides which cycles have ended. */
  today: string;
  /** The saved coach name; the entry point is offered under it. */
  coachName?: string;
  aiEnabled?: boolean;
}) {
  const groups = GROUPS.map((group) => ({
    ...group,
    cycles: cycles.filter((cycle) => group.stages.includes(stageOf(cycle, today))),
  })).filter((group) => group.cycles.length > 0);
  const empty = cycles.length === 0;
  const live = cycles.some((cycle) => cycle.status === "active");

  return (
    <main className="nx-page">
      <header className="nx-pagehdr">
        <div>
          <h1>Plan</h1>
          <p className="nx-pagehdr-sub">Your training cycles</p>
        </div>
        <Link href="/today" className="nx-iconbtn" aria-label="Today">
          <Icon name="house" />
        </Link>
      </header>

      <div className="grid gap-4">
        {/* Offered beside plans that exist, not only when there are none: most
            questions are about the plan someone is already training on. */}
        {aiEnabled && coachName ? (
          <CoachEntry
            coachName={coachName}
            subtitle="Questions about any of your plans"
            testId="plan-coach-entry"
          />
        ) : null}

        {empty ? (
          <section className="nx-box nx-plan-empty" data-testid="no-cycles">
            {/* An unfilled fortnight: what a cycle will look like once there is one. */}
            <span className="nx-days" aria-hidden="true">
              {Array.from({ length: CYCLE_DAY_COUNT }, (_, day) => (
                <i key={day} data-week-end={day === WEEK_DAY_COUNT - 1 || undefined} />
              ))}
            </span>
            <h2 className="nx-plan-empty-title">No cycles yet</h2>
            <p className="nx-plan-empty-text">
              Have one written for you, or build it yourself.
            </p>
            <GenerateFirstCycleButton />
          </section>
        ) : (
          <>
            {/* Every earlier cycle ended or was set aside: the generated
                cycle leads again, as it does on an empty screen. */}
            {live ? null : (
              <section className="nx-box nx-plan-empty" data-testid="no-live-cycle">
                <h2 className="nx-plan-empty-title">No active cycle</h2>
                <p className="nx-plan-empty-text">
                  Have the next one written for you, or build it yourself.
                </p>
                <GenerateFirstCycleButton next />
              </section>
            )}
            {groups.map((group) => (
              <section
                key={group.title}
                className={
                  group.stages.includes("ended") ? "nx-box nx-merge" : "nx-box"
                }
              >
                {/* Level 4 is the list's contract with its tests and readers. */}
                <h4 className="nx-box-head">{group.title}</h4>
                {group.cycles.map((cycle) => {
                  const stage = stageOf(cycle, today);
                  return (
                    <Fragment key={cycle.id}>
                      <Row
                        href={`/plan/${cycle.id}`}
                        icon={LOOK[stage].icon}
                        iconTint={LOOK[stage].tint}
                        title={cycle.goal ?? "Training cycle"}
                        subtitle={facts(cycle)}
                        accessory="chevron"
                        testId={`cycle-card-${cycle.id}`}
                      >
                        <span
                          className="nx-label"
                          data-tone={stage === "active" ? "now" : undefined}
                          data-testid={`cycle-status-${cycle.id}`}
                        >
                          {LOOK[stage].label}
                        </span>
                      </Row>
                      {/* Beside the cycle's row, not inside it: a link cannot
                        hold another link. */}
                      {stage === "ended" ? (
                        <div className="nx-merge-acts">
                          <Link
                            href={`/review/${cycle.id}`}
                            className="nx-btn nx-go"
                            data-variant="primary"
                            data-testid={`cycle-review-${cycle.id}`}
                          >
                            <Icon name="chartLine" />
                            <span>Review and plan the next one</span>
                          </Link>
                        </div>
                      ) : isReviewable(cycle, today) ? (
                        <Row
                          href={`/review/${cycle.id}`}
                          className="nx-plan-review"
                          icon="chartLine"
                          iconTint="var(--nx-ok-fg)"
                          title="Review"
                          accessory="chevron"
                          testId={`cycle-review-${cycle.id}`}
                        />
                      ) : null}
                    </Fragment>
                  );
                })}
              </section>
            ))}
          </>
        )}

        {/* Never the headline. With nothing live the generated cycle leads,
            so building by hand steps back and says what it is; beside a live
            cycle, starting another is not the next step, and reviewing an
            ended one is. */}
        <Link
          href="/plan/new"
          className="nx-btn nx-go"
          data-variant="plain"
          data-testid="new-cycle-link"
        >
          <Icon name="plus" />
          <span>{live ? "New cycle" : "Plan manually"}</span>
        </Link>
      </div>
    </main>
  );
}

const GROUPS: { title: string; stages: Stage[] }[] = [
  { title: "Active", stages: ["active"] },
  { title: "Cycle finished", stages: ["ended"] },
  { title: "Drafts", stages: ["draft"] },
  { title: "Done", stages: ["completed", "archived"] },
];

const LOOK: Record<Stage, { label: string; icon: IconName; tint?: string }> = {
  active: { label: "Active", icon: "calendar", tint: "var(--nx-now)" },
  ended: { label: "Finished", icon: "calendar" },
  draft: { label: "Draft", icon: "pencil" },
  completed: { label: "Completed", icon: "checkCircle", tint: "var(--nx-ok-fg)" },
  archived: { label: "Archived", icon: "folder" },
};

/** Dates, size and, when it was not written by hand, where the plan came from. */
function facts(cycle: CycleSummary): string {
  const source = TRAINING_CYCLE_SOURCE_LABELS[cycle.source];
  return [
    formatDateRange(cycle.startsOn, cycle.endsOn),
    count(cycle.workoutDayCount, "day"),
    count(cycle.plannedExerciseCount, "exercise"),
    ...(source === null ? [] : [source]),
  ].join(" · ");
}

function count(n: number, noun: string): string {
  return `${String(n)} ${noun}${n === 1 ? "" : "s"}`;
}

/**
 * Whether the cycle has a review to open. A completed cycle always has one;
 * an active one has one once its window has closed, because measuring it is
 * what completes it. An archived (reset) cycle and a draft never do.
 *
 * `today` is the reader's own date, read in their profile's time zone the way
 * the review screen reads it, so a cycle is never called Finished (and offered
 * for review) while its last day is still running where the reader is.
 */
function isReviewable(cycle: CycleSummary, today: string): boolean {
  if (cycle.status === "completed") return true;
  return cycle.status === "active" && cycle.endsOn < today;
}

/** An active cycle with a review to open has ended; any other keeps its status. */
function stageOf(cycle: CycleSummary, today: string): Stage {
  return cycle.status === "active" && isReviewable(cycle, today)
    ? "ended"
    : cycle.status;
}
