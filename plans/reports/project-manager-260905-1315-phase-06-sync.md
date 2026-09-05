# Phase 6 (Stats) Sync-Back Report

Scope: sync plan state for `plans/260903-0934-opengym-look-on-cyclefit/` now
that Phase 6 (Stats) is complete. Only `plan.md` and `phase-06-stats.md`
touched, per instructions. Read the four review/tester reports and both plan
files before editing; did not run git or verify commands (not available in my
toolset; relied on the main agent's verification evidence in the task brief).

## Changes made

**`phase-06-stats.md`**

- Front-matter `status: pending` → `status: completed`, added `completed:
2026-09-05` (matches the `completed:` field convention used in Phases 4-5;
  literal value `completed` matches Phases 1-2's convention — the plan
  already mixes `done`/`completed` across phase files, so I picked the exact
  word the task instruction used).
- All four Success Criteria checkboxes ticked, each with a `Met:` line citing
  the route, segments, server aggregates, screenshot count and test numbers
  from the task brief and the two tester reports.
- Added a `Delivered (2026-09-05)` section (matching the Phase 4/5 pattern):
  what shipped, verification numbers, and the four review/test reports by
  path. Lists the reviewer findings applied with their regression tests
  (body-map role fix, chunk-load retry, heatmap accessible names, `90d` range
  drop, stats-screen resync, plus the two new segment DOM tests).
- Added a `Deviations from this file's plan text` section (matching Phase 4's
  pattern): the extra `/api/stats/exercises` route, `SelectRow` picker
  instead of a search sheet, male-only body figure — all three already
  documented in-repo per the code-reviewer's report, now cross-referenced
  here too.
- Added a `Follow-ups (not done, deliberately...)` section (this exact
  heading already exists in `phase-04-progression-port.md`, so it is the
  plan's established place for this) recording the query-key scoping /
  QueryClient-singleton concern, marked pre-existing and repo-wide.
- Annotated the Risk Assessment's "Timebox cut" risk as not invoked (full
  scope shipped).

**`plan.md`**

- Overview progress line: "5 of 7 phases done" → "6 of 7 phases done", added
  the Phase 6 clause. No commit hash given (task brief didn't supply one and
  I have no git tool), so I wrote "implemented and verified... not yet
  committed" instead of inventing a hash.
- Phases table: Phase 6 row `Pending` → `Done`.
- The paragraph after the table: "Phases 6-7 have not started" → "Phase 7 has
  not started"; added a Phase 6 completion clause (full scope, timebox not
  triggered, verification numbers, not yet committed); fixed the cook-order
  sentence's stale "6, 7" / "Phase 6 depends on..." to "7" / "Phase 7 depends
  on Phases 3 and 5, both done, so it is next."
- Success Criteria: the Stats item flipped `[ ]` → `[x]` with a `Met:` line;
  the `pnpm verify`/integration/e2e criterion's evidence updated from
  "true through Phase 5" to "true through Phase 6" with the new integration
  numbers (25 files / 438 tests) and "Phase 7 has not run" (still unchecked
  overall, correctly, since it covers every phase).
- Left the screenshot criterion (item 3, Today/Workout/Plan/Library/
  Settings/Login) untouched — it does not name Stats, and Stats' own
  screenshots are now recorded under the Stats criterion itself.
- Left the tab-bar criterion (item 4) untouched — its wording (five-slot bar,
  icons, centre button, rest timer) doesn't reference Stats' routing target,
  so Phase 6's `/stats` vs `/history` change doesn't invalidate it. Decision 4
  and the Overview's "verified against HEAD" note still say "Until Phase 6
  exists the Stats tab routes to `/history`" — that clause is now stale, but
  it lives in the Decisions/Overview log (not a Success Criteria entry), so
  it's outside this task's explicit scope; flagging here rather than editing
  it silently.

## Query-key scoping concern

Recorded in `phase-06-stats.md`'s new `Follow-ups` section (that heading
already exists verbatim in `phase-04-progression-port.md`, so it's the plan's
established per-phase place for "not done, deliberately" items). Did not add
it to `plan.md` — `plan.md` has no equivalent follow-ups register (its Risks
section is about risks to delivering this plan, its Unresolved questions are
open decisions, neither fits a pre-existing repo-wide bug found in passing).

## Evidence relied on

Everything under "Met:"/"Delivered" comes from the task brief's "What
actually shipped" and "Verification evidence" sections (stated as verified by
the main agent this session) plus the two code-reviewer and two tester
reports, which independently confirm: `pnpm verify` green, integration 25
files/438 tests, e2e 30/30, all four Success Criteria met, and the specific
reviewer findings + their regression tests. I did not re-run any command
myself (no Bash tool in my toolset for this task).

## IMPORTANT — plan is not finished

Only 6 of 7 phases are done. **Phase 7 (Exercise media: openGym's GIF
pipeline) is still pending** and depends on Phases 3 and 5 (both done), so it
is unblocked and next in cook order. Also flag to the main agent: Phase 6's
work is implemented and verified but **not yet committed** — please commit it
(one commit per the two slice commits named in `phase-06-stats.md`'s
Implementation Steps: `feat(stats): add server aggregates for heatmap,
muscles and e1rm`, `feat(stats): add the stats screen with heatmap, body map
and 1rm charts`) before starting Phase 7, and complete Phase 7 to close out
this plan. Please finish the plan — this is the last phase standing between
this effort and being fully shipped.

## Unresolved questions

1. The tab-bar/History-routing "Until Phase 6 exists..." clause in Decision 4
   and the Overview's verified-state note is now stale (Phase 6 exists,
   `nav-stats` routes to `/stats`). Left untouched since it's not a
   Success-Criteria entry and outside this task's stated scope — worth a
   follow-up edit pass if the main agent wants the Decisions log fully
   current.
2. Same question the Phase 6 reviewers raised and I did not re-adjudicate:
   is the `90d` range removal and the whole-history e1RM metric-selection
   `.some()` behavior (per the server-slice code review) considered fully
   closed, or does either need a product decision beyond "dropped"/"applied"?
   The task brief states these were fixed with regression tests, so I took
   that as resolved for sync-back purposes, but the original review reports
   raised it as worth a decision.

Status: DONE
Summary: Phase 6 marked completed in both plan.md and phase-06-stats.md with
evidence-backed Success Criteria, a Delivered/Deviations/Follow-ups section
added to the phase file matching the plan's existing Phase 4/5 convention,
and the query-key scoping concern recorded in phase-06-stats.md's Follow-ups
section (the plan's established place for it). Only files touched:
plan.md, phase-06-stats.md.
Concerns: Phase 6 work is verified but not yet committed — flagged to main
agent. Phase 7 remains; plan is not done.
