import Link from "next/link";
import { Fragment } from "react";

import { Icon, type IconName } from "@/components/icon";
import { Row } from "@/components/nx";
import { CoachEntry } from "@/features/coach/coach-entry";
import { GenerateFirstCycleButton } from "@/features/cycles/generate-first-cycle-button";
import { formatDateRange } from "@/lib/cycles/describe";
import { CYCLE_DAY_COUNT, WEEK_DAY_COUNT } from "@/lib/cycles/plan-input";
import { TRAINING_CYCLE_SOURCE_LABELS } from "@/lib/cycles/labels";
import { todayLocalDate } from "@/lib/dates/local-date";
import type { CycleSummary } from "@/server/repositories/cycle-editor";

type Status = CycleSummary["status"];

/**
 * `/plan`: every cycle this user has, as boxes of rows by where each one
 * stands. The live cycle reads blue, the world's "now"; a finished one reads
 * green, work done; drafts and archived ones stay neutral.
 *
 * A Server Component. The logger never reads its plan from here (it has the
 * offline snapshot), so a client fetch would only add a round-trip.
 */
export function CycleList({
  cycles,
  coachName,
  aiEnabled = false,
}: {
  cycles: CycleSummary[];
  /** The saved coach name; the entry point is offered under it. */
  coachName?: string;
  aiEnabled?: boolean;
}) {
  const today = todayLocalDate();
  const groups = GROUPS.map((group) => ({
    ...group,
    cycles: cycles.filter((cycle) => group.statuses.includes(cycle.status)),
  })).filter((group) => group.cycles.length > 0);
  const empty = cycles.length === 0;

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
          groups.map((group) => (
            <section key={group.title} className="nx-box">
              {/* Level 4 is the list's contract with its tests and readers. */}
              <h4 className="nx-box-head">{group.title}</h4>
              {group.cycles.map((cycle) => (
                <Fragment key={cycle.id}>
                  <Row
                    href={`/plan/${cycle.id}`}
                    icon={LOOK[cycle.status].icon}
                    iconTint={LOOK[cycle.status].tint}
                    title={cycle.goal ?? "Training cycle"}
                    subtitle={facts(cycle)}
                    accessory="chevron"
                    testId={`cycle-card-${cycle.id}`}
                  >
                    <span
                      className="nx-label"
                      data-tone={cycle.status === "active" ? "now" : undefined}
                      data-testid={`cycle-status-${cycle.id}`}
                    >
                      {LOOK[cycle.status].label}
                    </span>
                  </Row>
                  {/* Its own row, not a control inside the cycle's: a link
                      cannot hold another link. */}
                  {isReviewable(cycle, today) ? (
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
              ))}
            </section>
          ))
        )}

        {/* With nothing planned the generated cycle is the headline offer, so
            building by hand steps back and says what it is. */}
        <Link
          href="/plan/new"
          className="nx-btn nx-go"
          data-variant={empty ? "plain" : "primary"}
          data-testid="new-cycle-link"
        >
          <Icon name="plus" />
          <span>{empty ? "Plan manually" : "New cycle"}</span>
        </Link>
      </div>
    </main>
  );
}

const GROUPS: { title: string; statuses: Status[] }[] = [
  { title: "Active", statuses: ["active"] },
  { title: "Drafts", statuses: ["draft"] },
  { title: "Done", statuses: ["completed", "archived"] },
];

const LOOK: Record<Status, { label: string; icon: IconName; tint?: string }> = {
  active: { label: "Active", icon: "calendar", tint: "var(--nx-now)" },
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
 * `today` comes from the server's calendar, so it can run a few hours ahead
 * of the reader's. That is harmless: the review screen checks eligibility
 * again and tells an early arrival when the window closes.
 */
function isReviewable(cycle: CycleSummary, today: string): boolean {
  if (cycle.status === "completed") return true;
  return cycle.status === "active" && cycle.endsOn < today;
}
