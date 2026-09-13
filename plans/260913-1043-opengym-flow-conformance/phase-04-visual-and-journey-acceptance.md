---
phase: 4
title: "Visual and journey acceptance"
status: complete
priority: P1
effort: "1d"
dependencies: [3]
---

# Phase 4: Visual and journey acceptance

## Overview

Close the full re-review with current visual and interaction evidence, including
unchanged screens. Record the precise changes and intentional differences.

## Requirements

- Compare all source-mapping rows: Today, Plan/editor, Coach, Workout idle and
  active, Stats/History, Library/detail, Settings/security, Login/Register and
  Onboarding. Include install, offline fallback, reauth, unsynced history,
  failed-operation/original-schedule recovery, cycle review, Inspiration and
  history import. Supplemental screens receive an interaction/visual review;
  their underlying domain algorithms are outside this UI audit.
  Enumerate Library/new, History/detail, Inspiration inbox/review, workout
  timers/endings and Coach proposal review as separate states in the report.
- Capture 375px phone and 1280px desktop, light/dark, relevant pending/error/
  empty/offline states. No generic assertion that passing tests proves visual
  similarity. Historical screenshots are not a fresh baseline.
- Keep useful CycleFit differences, including richer prescriptions, cycles,
  equipment selection, routed details, stats segments and coach controls.
- Verify keyboard submission/focus, 44px touch targets, overlays, text overflow,
  readable contrast and reduced motion on changed surfaces.

## Architecture

Evidence belongs in this plan's `reports/` and captures directory. Use test
accounts only in isolated test databases. Run production verification in an
isolated worktree; inventory deterministic ports before starting processes,
stop only owned processes and clean them before removing the worktree.
Back up before test-database schema/data changes. Never run two shared-DB
integration/e2e processes at once.

## Related Code Files

- Review all phase-owned source and changed tests.
- Update smallest owning passages: `docs/DESIGN_SYSTEM.md`, `docs/PWA.md`,
  `docs/OFFLINE_SYNC.md` and `docs/PRODUCT_SPEC.md` only where behavior changed.
- Preserve/update `NOTICE.md` and derived-file headers only for copied source.
- Record evidence in this plan, not by rewriting prior completed history.
- Existing commands: `package.json` scripts and `playwright.config.ts` own gates.

## Implementation Steps

1. Re-run focused DOM suites first, then lint/typecheck and the unit/DOM suite.
   Build with `pnpm verify` in the isolated checkout. Read actual exit statuses.
2. Run auth, planning, workout, coach and offline browser journeys; shared
   contracts justify the full browser suite. If data behavior changed despite
   the plan's intent, run relevant integration tests and explain why.
3. A failed initial navigation is a failure to investigate, not automatically
   a cold-start flake. Save trace/error evidence; rerun narrowly and record both
   outcomes without silently enabling retries or reporting an unqualified pass.
4. Compare fresh before/after and pinned-source references with a per-screen
   keep/improve/intentional-difference table. Fix evidence-backed visual defects
   within existing scope; bring new product choices back for a decision.
   For each screen judge primary action, information hierarchy, density,
   navigation and empty/loading/error feedback against the representative
   workout's design language. Record functional results separately from this
   rendered assessment; a pass in one column never implies a pass in the other.
5. Confirm focused-mode draft retention, owner-safe recovery, saved-only
   activation, direct Start and Coach continuity in rendered user journeys.
6. Review diff for secrets/PII, attribution and unrelated edits. Record commit
   IDs, commands, outcomes and any unperformed manual device tests. Update only
   this plan's completion state and related-plan links supported by evidence.
7. Close owned agents/processes. Deliver the tested result for the user's
   review; deployment/account changes require their own explicit task context.

## Todo

- [x] Every mapped and supplemental surface has a reviewed disposition/capture.
      [report](./reports/phase-04-visual-and-journey-acceptance.md) §2, over `captures/after/` (47 screens × 4 variants) against
      `captures/before/` (21 × 4 from `main@57c76e8`).
- [x] First-run, focused/overview training, recovery and Coach journeys pass.
      `pnpm test:e2e` 69 passed, exit 0; capture suites 8 passed, exit 0.
      [report](./reports/phase-04-visual-and-journey-acceptance.md) §3.
- [x] Light/dark phone/desktop, keyboard, touch and reduced-motion checks
      recorded. 375 and 1280, dark and light. [report](./reports/phase-04-visual-and-journey-acceptance.md) §4 — keyboard submission
      proven on both forms, 106 controls measured, `.sheet`/`.today-row` motion
      probed on and off. Contrast is measured with the alpha composited, which
      put `--label-3` at 2.65:1. Brought back for a decision, then taken: both
      muted label tiers raised, the inline segmented cell taken from 42px to
      44px and the file inputs restyled, all re-measured in both themes
      ([report](./reports/phase-04-visual-and-journey-acceptance.md) §9).
- [x] No changed data/auth/offline/approval invariant fails regression tests.
      `pnpm verify` exit 0 — 204 files, 2863 tests; full browser suite exit 0.
- [x] Production compile and actual test results recorded, without inherited
      counts. [report](./reports/phase-04-visual-and-journey-acceptance.md) §1; every figure read from this phase's own runs, and the
      one `format:check` failure is recorded with its cause.
- [x] Source attribution and owning docs reflect the actual final behavior.
      `NOTICE.md` and the derived-file headers are unchanged — no upstream
      source was copied in this phase. Updated: `docs/DESIGN_SYSTEM.md` §4 and
      the Coach / Workout (idle) / Workout (active) / Settings inventory rows,
      `docs/PWA.md` §4, `docs/PRODUCT_SPEC.md` §12 and §13, and
      `docs/DESIGN_SYSTEM.md` §1.1/§3 for the raised label tiers, the
      per-variant segmented hit area and `.field[type="file"]`.
- [x] No source changes outside the agreed scope or orphaned processes remain.
      Diff reviewed for secrets/PII and unrelated edits ([report](./reports/phase-04-visual-and-journey-acceptance.md) §7); the three
      temporary capture specs and the baseline worktree are deleted and ports
      3100/3101/3199 are free.

## Success Criteria

The outcome contract's criteria are demonstrated; remaining manual phone
installation checks are named as unperformed, not silently checked off.

## Risk Assessment

Source parity can mask a poor actual layout; current browser captures are the
gate. An upstream feature list is not a request to import all features. Keep
rollbacks per frontend slice; no migration/data rollback should be needed.
