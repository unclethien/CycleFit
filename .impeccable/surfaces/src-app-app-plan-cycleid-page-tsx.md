---
version: 1
slug: "src-app-app-plan-cycleid-page-tsx"
primary_target: "src/app/(app)/plan/[cycleId]/page.tsx"
related_targets: ["src/app/(app)/plan/new/page.tsx"]
---

## Scope

The cycle editor, `/plan/[cycleId]` and `/plan/new` (the same `CycleEditor`), with its sheets: exercise picker, exercise settings, group settings, planned sets, plan-change preview, the review diff panel, and the active cycle's reset and swap controls. Mode: Operate. Read seated and online, but used one-handed on a phone.

## Audience and task

The owner and invitees, planning the next fourteen days. On a draft: read what the plan says for itself, set the start date and goal, name each day, mark rest days, add and tune exercises, then start the plan. On a live cycle: read it, reset it before the first workout, or swap two days.

Constraints:

- Every test id, role and accessible name is kept.
- All fourteen days stay on the page. Each day's name field, Rest switch, Add exercise and exercise rows are reachable without an extra step (the e2e journeys click them directly).
- The draft-start contract holds:
  - `Start this plan` (`activate-cycle`) is the one primary action.
  - `Save draft` (`save-cycle`) is visibly secondary.
  - `Not started yet` (`draft-status`) shows on drafts only.
  - `startPlan` and `busy` semantics are unchanged.
- 44px targets. 4.5:1 body contrast in both themes and every accent.

## Direction contract

THESIS: the fortnight read like a repository's commit list. Days hang off one vertical rail, week by week, and starting the plan is the merge.

OWN-WORLD: the contribution-log world as recorded in `src-app-app-workout-page-tsx.md`: neutral grounds, 1px bordered boxes with grey headers, pill labels, Mona Sans, green for work, blue for now, red only for the diff's old value and field errors.

STRUCTURE (locked 2026-09-25, surface round key 5fc2af93, card `commit-history`):

- **Header:** back button, title, date range, and the `Not started yet` label on drafts.
- **Top boxes:** the draft note box, the review diff, the locked notice, the coach entry, and the active cycle's reset and swap boxes.
- **Settings box:** start date and goal.
- **Week sections:** `Week 1 · Sep 25 – Oct 1` and `Week 2 · …`, each a thin rail on the left with one node per day.
  - The nodes carry state: a filled green node is a workout day with exercises; a hollow node is a workout day not filled in yet; a small faint dot is a rest day; a red ring is a day with an error.
  - A workout day is a box off the rail. Its grey header holds `Day 1 · Fri, Sep 25` and the Rest switch. Below that come the name field, one-line exercise rows (name, then sets × reps · rest; the progression rule as a pill), and a footer with Add exercise, Add group and the estimate.
  - A rest day shrinks to one line on the rail: `Day 2 · Sat, Sep 26 · Rest day` and its switch.
- **Merge box** at the end, on drafts:
  - A status line saying what starting does.
  - The errors.
  - Full-width green `Start this plan`.
  - `Save draft` secondary.
  - `Use the deterministic plan instead` when offered.
  - Discard or Reject as a quiet danger action.

FIRST VIEWPORT: at 375px on a generated draft: header with the label, the plan's note, the start date and goal, and the top of Week 1 with Day 1's box on the rail.

FINISH: the finish review against this contract; the captures show the primary/secondary hierarchy and the draft label at 375px.

## Signature interaction and motion

None added. Adding an exercise fills that day's node green in one step (no animation); state changes only, instant under reduced motion.

## Reference artifacts

- Decision record: `plans/260925-0938-impeccable-frontend-redesign/reports/direction/payload-editor-round-1.json`, answer `commit-history`, code-led.
- Before captures: `out/before-editor/` in the worktree.
