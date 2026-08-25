import Link from "next/link";

import type { CycleSummary } from "@/server/repositories/cycle-editor";

/**
 * `/plan` — the cycles this user has.
 *
 * A Server Component: this is not on the offline path (the logger reads its
 * plan from the Dexie snapshot, not from here), so there is nothing to gain
 * from a client fetch and a round-trip to lose.
 *
 * Cards rather than a table. PRODUCT_SPEC §13 keeps planning surfaces in the
 * same class as the logger at every viewport.
 */

const STATUS_LABELS: Record<CycleSummary["status"], string> = {
  draft: "Draft",
  active: "Active",
  completed: "Completed",
  archived: "Archived",
};

export function CycleList({ cycles }: { cycles: CycleSummary[] }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-6 px-6 py-8">
      <header className="flex items-baseline justify-between gap-4">
        <h1 className="text-2xl font-semibold">Plans</h1>
        <Link href="/today" className="text-sm underline">
          Today
        </Link>
      </header>

      {cycles.length === 0 ? (
        <p className="text-[var(--color-ink-muted)]" data-testid="no-cycles">
          No cycles yet. Build one and start training.
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {cycles.map((cycle) => (
            <li key={cycle.id}>
              <Link
                href={`/plan/${cycle.id}`}
                data-testid={`cycle-card-${cycle.id}`}
                className="flex flex-col gap-1 rounded-xl border border-[var(--color-border-subtle)] px-4 py-4"
              >
                <span className="flex items-baseline justify-between gap-2">
                  <span className="font-medium">
                    {cycle.startsOn} → {cycle.endsOn}
                  </span>
                  <span
                    className="text-sm text-[var(--color-ink-muted)]"
                    data-testid={`cycle-status-${cycle.id}`}
                  >
                    {STATUS_LABELS[cycle.status]}
                  </span>
                </span>
                {cycle.goal === null ? null : (
                  <span className="text-sm">{cycle.goal}</span>
                )}
                <span className="text-sm text-[var(--color-ink-muted)]">
                  {cycle.workoutDayCount} days · {cycle.plannedExerciseCount} exercises
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <Link
        href="/plan/new"
        data-testid="new-cycle-link"
        className="self-start rounded-lg bg-[var(--color-accent)] px-4 py-3 font-medium text-[var(--color-accent-ink)]"
      >
        New cycle
      </Link>
    </main>
  );
}
