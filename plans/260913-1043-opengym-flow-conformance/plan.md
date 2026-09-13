---
title: "openGym-inspired flows and focused workouts"
description: "Adapt openGym interaction patterns while preserving CycleFit planning, coaching and offline safety"
status: complete
priority: P1
effort: "5–7 engineering days; provisional until rendered baseline"
tags: [frontend, ux, workout, offline]
created: 2026-09-13
---

# openGym-inspired flows and focused workouts

## Overview

Full re-review of the existing port, followed by bounded improvements to first
use, workout execution, plan activation and Coach continuity. The user accepted
focused exercise/superset navigation with an overview option on 2026-09-13.
Use [the outcome contract](./brainstorm.md) and [source review](./reports/source-review.md);
preserve the existing design system and backend contracts.

## Goals

One clear next action, fewer unnecessary route changes, consistent controls,
and no loss of unsaved input or offline work. Fidelity means interaction and
hierarchy; it does not require copying every upstream feature or removing
allowed Tailwind layout utilities.

The experience to demonstrate is: identify today's workout → Start/Resume →
understand the current exercise and set → log → rest → see the next action →
finish with clear progress feedback. Validate this journey early with one
representative workout containing a superset and timed work. All six repairs
and the full screen inventory remain in scope.

## Phases

1. [Entry, settings and recovery](./phase-01-start.md)
2. [Daily training flow](./phase-02-daily-training-flow.md)
3. [Coach and supporting surfaces](./phase-03-coach-and-supporting-surfaces.md)
4. [Visual and journey acceptance](./phase-04-visual-and-journey-acceptance.md)

All four phases are complete, executed in order 1 → 2 → 3 → 4. Four groups
isolated auth/queue identity, workout writes, Coach state, and the final
cross-screen review. Phase frontmatter is canonical; do not claim completion
from old test logs. The work is on `main` and **uncommitted** — baseline
`57c76e8` — pending the user's review.

## Dependencies and routing

- Baseline: `main@57c76e8`; no application changes during planning.
- Completed prerequisites: [original port](../260903-0934-opengym-look-on-cyclefit/plan.md),
  [password sign-in](../260913-0340-password-signin-and-install-step/plan.md).
- Related unfinished work: [whole app](../260824-1805-cyclefit-whole-app-implementation/plan.md)
  and [coach controls](../260907-1605-ai-coach-and-plan-controls/plan.md).
  Coordinate shared UI ownership; their device/research gates are not dependencies
  of these presentation changes and are not closed by this plan.
- Astra High (`gpt-6-astra`, `high`) for planning/review; Astra Low
  (`gpt-6-astra`, `low`) for bounded coding jobs. Verify returned model routing;
  do not silently substitute models. No parallel shared-tree writers or DB suites.
- Follow `ak-frontend-design` in reference-adaptation mode. Existing system fonts,
  component classes and tokens override generic marketing/from-scratch rules.
- Carry `--advice` into implementation: Kongming on Astra High at design and
  high-risk integration checkpoints; Astra Low remains the coding tier.
- No schema change, production data mutation or deployment in this planning task.

## Success Criteria

- [x] Every mapped screen has a disposition with source and rendered evidence.
      [Phase 4 §2](./reports/phase-04-visual-and-journey-acceptance.md).
- [x] The representative workout makes current set, next action, timer, overview
      and completion feedback understandable before broad visual changes.
      Captures `17`–`21`.
- [x] Focus/overview navigation preserves row drafts, timers, group semantics and
      writes. `tests/dom/workout-focus.test.tsx`.
- [x] Start opens a usable chooser; draft activation cannot ignore visible unsaved
      changes. Captures `16` and `13`.
- [x] Password and passkey recovery both verify queue ownership before resuming
      sync. `tests/dom/reauthentication-prompt.test.tsx`,
      `e2e/workout-recovery.spec.ts`.
- [x] Coach expansion preserves context, composer and pending review without
      duplicate sends. Captures `40`–`47`; one `CoachHost` mount.
- [x] Login/Register submit by keyboard; training setup/install help are
      discoverable. Proven in `captures/interaction-audit-375.json`; captures
      `33`, `34`.
- [x] Fresh mobile/desktop, light/dark comparisons and changed journeys pass.
      375 and 1280, dark and light, before and after.
- [x] Focused tests, lint/typecheck, isolated production build and relevant
      regressions pass. `pnpm verify` exit 0 (2863 tests); `pnpm test:e2e` 69
      passed; the baseline worktree compiled clean too.

## Planning validation

The [Astra High source review](./reports/source-review.md) and
[plan review with resolved findings](./reports/plan-review.md) are complete.
The controller checked cross-phase ownership, acceptance criteria and source
links. AgentKit validation passes. The rendered baseline and the implementation
tests are no longer pending: both are in
[the phase 4 report](./reports/phase-04-visual-and-journey-acceptance.md), whose
open findings — `--label-3` at 2.65:1 above all — are for the user to decide on. AgentKit created these files but could not update its
index or pin the worktree pointer due sandbox permissions; use this explicit
plan path. No runtime task tracker is exposed; phase checklists track work.

[Kongming's Astra High advice](./reports/kongming-260913-1131-advice.md) gives a
qualified go: lead with the visible training journey and an early design
checkpoint. Counsel used documentation and a partial plan read, not independent
source verification. Its bounded design refinements are incorporated.

## Open decisions

None blocks this scope. Exercise reordering, Library-to-draft insertion and
adopting a newer upstream revision are separate product choices, not implied
by the accepted focused mode. Record additional findings without silently
adding those features or deleting CycleFit capabilities.

<!-- slug: opengym-flow-conformance -->
