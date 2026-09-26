---
version: 1
slug: "src-app-app-review-cycleid-page-tsx"
primary_target: "src/app/(app)/review/[cycleId]/page.tsx"
related_targets: []
---

## Scope

The cycle review, `/review/[cycleId]` (`ReviewScreen`), with the exercise rows, the moves and the next-cycle offer; also Today's way into it, `EndedCycleCard` (`cycle-ended`). Mode: Operate. Read seated and online, after a fortnight ends.

## Audience and task

The owner and invitees, once a cycle's fourteen days are behind them. Measure the cycle, read what moved per exercise, see which of the engine's moves are ready and why the rest are not, mark an exercise "Not for me", then plan the next cycle (deterministic, or by the model when one is bound) and open the draft.

Constraints:

- Every test id, role and accessible name is kept. Each exercise stays a `section` named by the exercise.
- Every move stays on the page, ready and blocked alike, in the server's order within its scope section (`review-actions-<scope>`). A blocked move keeps the word "Blocked" and its reasons; a ready one keeps "Ready".
- Figures are unchanged text: `100%`, `4 of 6`, `3 of 3`, `2 RIR`, `Not rated`.
- A move row reports ready or blocked as `data-state`, not as a class.
- 44px targets. 4.5:1 body contrast in both themes and every accent, blocked rows included (dimmed by colour, never by opacity).

## Direction contract

THESIS: a training ledger. The fortnight's exercises and the engine's moves sit in tight ruled tables, and the numbers stand in columns you can run a finger down.

OWN-WORLD: the contribution-log world as recorded in `src-app-app-workout-page-tsx.md`: neutral grounds, 1px bordered boxes with grey headers, pill labels, Mona Sans with tabular numerals, green for work, blue for now, red only for errors and pain.

STRUCTURE (locked 2026-09-25, surface round key 229492ca, card `ledger`):

- **Header:** back button, `Cycle review`, the measured date range.
- **State boxes** as bordered boxes with grey heads: still running, no review (archived), ready to review with the primary `Compute review`, out of date with `Refresh review`.
- **Numbers strip:** one box ruled into four columns (Adherence, Sets done, Workouts, Records), small label over a large tabular figure. The deferred-sets line runs under the strip. The "Not recorded" note follows the box.
- **Exercises table:** one box. A column header row (Exercise, Sets, Effort, Stalls), then one ruled row per exercise:
  - Line one: the name and its status label, then Sets, Effort and Stalls as right-aligned tabular columns.
  - Below, spanning the row: the trend, the target, the last completion and the Next sentence, small and muted, then a small `Not for me?`.
  - Each cell carries its own label for a screen reader; the header row is visual only.
- **Moves tables:** one box per scope, headed by the scope. A column header row (Move, Status), then one ruled row per move:
  - The title (`Add weight · Bench Variation 00`), its explanation and any further reasons.
  - Refresh candidates as nested ruled rows.
  - The status column holds a `Ready` or `Blocked` label.
  - A blocked row is muted in colour; a ready row keeps full contrast and a green label.
- **Merge box** at the end, as in the editor but off the rail:
  - A status line `Next cycle` with what planning does.
  - The stale note and errors.
  - Full-width actions: `Ask AI to plan the next cycle` primary when a model is bound, `Use deterministic plan` tinted beside it or primary alone; `Open the drafted plan` once a draft exists.

FIRST VIEWPORT: at 375px on a measured review: header, the numbers strip, and the head of the exercises table with its first row.

FINISH: the finish review against this contract; the captures show the ledger's columns at 375px without horizontal scroll.

## Signature interaction and motion

None added. State changes only, instant under reduced motion.

## Reference artifacts

- Decision record: `/Users/thiennguyen/Documents/GitHub/CycleFit/plans/260925-0938-impeccable-frontend-redesign/reports/direction/payload-review-round-1.json`, answer `ledger`, code-led. Round keys in `surface-rounds.md` beside it.
- Before captures: `out/before-review/` in the worktree.
