import Link from "next/link";

import { Icon } from "@/components/icon";
import { CoachEntry } from "@/features/coach/coach-entry";
import { CycleRow, stageOf, type Stage } from "@/features/cycles/cycle-row";
import { GenerateFirstCycleButton } from "@/features/cycles/generate-first-cycle-button";
import { OlderCycles } from "@/features/cycles/older-cycles";
import { CYCLE_DAY_COUNT, WEEK_DAY_COUNT } from "@/lib/cycles/plan-input";
import type { CycleSummary } from "@/server/repositories/cycle-editor";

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
  olderCursor = null,
}: {
  cycles: CycleSummary[];
  /** Where the plans before this list begin, when there are any. */
  olderCursor?: string | null;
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
                {/* A group is a section of the page: level 2 under its h1, so the
                    heading outline has no gap. The look is the class's. */}
                <h2 className="nx-box-head">{group.title}</h2>
                {group.cycles.map((cycle) => (
                  <CycleRow key={cycle.id} cycle={cycle} today={today} />
                ))}
              </section>
            ))}
          </>
        )}

        {olderCursor === null ? null : (
          <OlderCycles cursor={olderCursor} today={today} />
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
