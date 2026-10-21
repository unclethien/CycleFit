import Link from "next/link";
import { Fragment } from "react";

import { Icon, type IconName } from "@/components/icon";
import { Row } from "@/components/nx";
import { formatDateRange } from "@/lib/cycles/describe";
import { TRAINING_CYCLE_SOURCE_LABELS } from "@/lib/cycles/labels";
import type { CycleSummary } from "@/server/repositories/cycle-editor";

/** What a row of the plan list reads from a cycle. */
export type CycleRowData = Pick<
  CycleSummary,
  | "id"
  | "status"
  | "startsOn"
  | "endsOn"
  | "goal"
  | "source"
  | "workoutDayCount"
  | "plannedExerciseCount"
>;

type Status = CycleSummary["status"];
/** Where a cycle stands: its status, plus an active cycle whose days are over. */
export type Stage = Status | "ended";

const LOOK: Record<Stage, { label: string; icon: IconName; tint?: string }> = {
  active: { label: "Active", icon: "calendar", tint: "var(--nx-now)" },
  ended: { label: "Finished", icon: "calendar" },
  draft: { label: "Draft", icon: "pencil" },
  completed: { label: "Completed", icon: "checkCircle", tint: "var(--nx-ok-fg)" },
  archived: { label: "Archived", icon: "folder" },
};

/** Dates, size and, when it was not written by hand, where the plan came from. */
function facts(cycle: CycleRowData): string {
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
function isReviewable(cycle: CycleRowData, today: string): boolean {
  if (cycle.status === "completed") return true;
  return cycle.status === "active" && cycle.endsOn < today;
}

/** An active cycle with a review to open has ended; any other keeps its status. */
export function stageOf(cycle: CycleRowData, today: string): Stage {
  return cycle.status === "active" && isReviewable(cycle, today)
    ? "ended"
    : cycle.status;
}

/** One cycle of the plan list: its row, and the review beside it when it has one. */
export function CycleRow({ cycle, today }: { cycle: CycleRowData; today: string }) {
  const stage = stageOf(cycle, today);

  return (
    <Fragment>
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
      {/* Beside the cycle's row, not inside it: a link cannot hold another link. */}
      {stage === "ended" ? (
        <div className="nx-merge-acts">
          <Link
            // The tap is the request to measure: see the review screen.
            href={`/review/${cycle.id}?measure=1`}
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
}
