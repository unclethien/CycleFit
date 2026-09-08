/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Plan.jsx, the routines list and empty state), licensed
 * AGPL-3.0-or-later; see NOTICE.md. Adapted: the items are CycleFit's training
 * cycles grouped by status, rendered on the server from the repository, with
 * no week schedule or starter plan.
 */
import Link from "next/link";
import { Fragment } from "react";

import { Icon, type IconName } from "@/components/icon";
import { CoachEntry } from "@/features/coach/coach-entry";
import { GenerateFirstCycleButton } from "@/features/cycles/generate-first-cycle-button";
import { formatDateRange } from "@/lib/cycles/describe";
import { TRAINING_CYCLE_SOURCE_LABELS } from "@/lib/cycles/labels";
import { todayLocalDate } from "@/lib/dates/local-date";
import type { CycleSummary } from "@/server/repositories/cycle-editor";

/**
 * `/plan` — the cycles this user has.
 *
 * A Server Component: this is not on the offline path (the logger reads its
 * plan from the Dexie snapshot, not from here), so there is nothing to gain
 * from a client fetch and a round-trip to lose.
 */

const STATUS_LABELS: Record<CycleSummary["status"], string> = {
  draft: "Draft",
  active: "Active",
  completed: "Completed",
  archived: "Archived",
};

const STATUS_ICONS: Record<CycleSummary["status"], IconName> = {
  draft: "pencil",
  active: "calendar",
  completed: "checkCircle",
  archived: "folder",
};

const SECTIONS: { title: string; statuses: CycleSummary["status"][] }[] = [
  { title: "Active", statuses: ["active"] },
  { title: "Drafts", statuses: ["draft"] },
  { title: "Done", statuses: ["completed", "archived"] },
];

/**
 * Whether this cycle has a review to open.
 *
 * A completed cycle always does; an active one does once its window has
 * closed, because measuring it is the user action that completes it. A cycle
 * the user reset is archived and never gets one, and a draft has nothing to
 * measure.
 *
 * `today` is read from this render's clock, which on the server is the server's
 * calendar rather than the reader's. Being a few hours early is harmless: the
 * review screen asks the server for eligibility again and tells anyone who
 * arrived too soon when the window actually closes.
 */
function isReviewable(cycle: CycleSummary, today: string): boolean {
  if (cycle.status === "completed") return true;
  return cycle.status === "active" && cycle.endsOn < today;
}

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
  const sections = SECTIONS.map((section) => ({
    ...section,
    cycles: cycles.filter((cycle) => section.statuses.includes(cycle.status)),
  })).filter((section) => section.cycles.length > 0);

  return (
    <main className="page">
      <div className="hdr">
        <div>
          <h1>Plan</h1>
          <div className="sub">Your training cycles</div>
        </div>
        <Link href="/today" className="iconbtn" aria-label="Today">
          <Icon name="house" />
        </Link>
      </div>

      {/* Offered for the plans that already exist, not only from the empty
          state: the questions a person has about a plan are mostly about one
          they are already training on. */}
      {aiEnabled && coachName ? (
        <CoachEntry
          coachName={coachName}
          subtitle="Questions about any of your plans"
          testId="plan-coach-entry"
        />
      ) : null}

      {cycles.length === 0 ? (
        <div className="empty" data-testid="no-cycles">
          <div className="ico">
            <Icon name="clipboard" />
          </div>
          No cycles yet.
          <br />
          Have one written for you, or build it yourself.
          <div style={{ height: 14 }} />
          <GenerateFirstCycleButton />
        </div>
      ) : (
        sections.map((section) => (
          <section key={section.title}>
            <h4 className="sec">{section.title}</h4>
            <div className="list">
              {section.cycles.map((cycle) => (
                /* The card is itself a link, so the review affordance is a
                   sibling rather than a control inside it — an anchor cannot
                   contain another one. */
                <Fragment key={cycle.id}>
                  <Link
                    href={`/plan/${cycle.id}`}
                    className="item"
                    data-testid={`cycle-card-${cycle.id}`}
                  >
                    <span className="lrow-i">
                      <Icon name={STATUS_ICONS[cycle.status]} />
                    </span>
                    <div className="grow">
                      <div className="tt">{cycle.goal ?? "Training cycle"}</div>
                      <div className="ss">
                        {formatDateRange(cycle.startsOn, cycle.endsOn)} ·{" "}
                        {cycle.workoutDayCount} days · {cycle.plannedExerciseCount}{" "}
                        exercises
                        {/* Where it came from sits on the facts line rather than
                          in a second chip: a phone-width row has space for one
                          tag before the title starts losing words. */}
                        {TRAINING_CYCLE_SOURCE_LABELS[cycle.source] === null ? null : (
                          <> · {TRAINING_CYCLE_SOURCE_LABELS[cycle.source]}</>
                        )}
                      </div>
                    </div>
                    <span
                      className={cycle.status === "active" ? "tag acc" : "tag"}
                      data-testid={`cycle-status-${cycle.id}`}
                    >
                      {STATUS_LABELS[cycle.status]}
                    </span>
                    <Icon name="chevronRight" className="chev" />
                  </Link>
                  {isReviewable(cycle, today) ? (
                    <Link
                      href={`/review/${cycle.id}`}
                      className="btn sm tinted"
                      style={{ alignSelf: "flex-start" }}
                      data-testid={`cycle-review-${cycle.id}`}
                    >
                      <Icon name="chartLine" />
                      <span>Review</span>
                    </Link>
                  ) : null}
                </Fragment>
              ))}
            </div>
          </section>
        ))
      )}

      <div style={{ height: 18 }} />
      {/* With nothing on the plan the generated route above is the headline
          offer, so this one steps back to a secondary and says what it is. */}
      <Link
        href="/plan/new"
        className={cycles.length === 0 ? "btn" : "btn primary"}
        data-testid="new-cycle-link"
      >
        <Icon name="plus" />
        <span>{cycles.length === 0 ? "Plan manually" : "New cycle"}</span>
      </Link>
    </main>
  );
}
