---
title: Plan Phase 2 and Phase 3 review fixes
date: 2026-09-01
summary: "Created and red-teamed the remediation plan, preserving Phase 1 changes and staging risky migrations."
---

# Plan Phase 2 and Phase 3 review fixes

## What happened

- Reviewed Phase 2 and Phase 3 through D5 in parallel.
- Fresh gates passed: 688 unit/DOM, 320 integration, and 30 Playwright tests.
- Created the six-phase remediation plan at `plans/260901-1443-fix-phase-2-and-phase-3-review-findings/`.
- Preserved the completed but uncommitted Phase 1 fixes.
- Initial red team returned NO-GO on history/source migration sequencing and finding traceability.
- Staged both migrations for old-writer compatibility and added an 18-row proof matrix; red team then returned GO.

## Decisions

- Keep all ten workout operation kinds.
- Lock owning session/cycle rows before child writes.
- Use additive history metadata snapshots with nullable migration, compatible writers/read fallback, audit, then constraints.
- Deploy a serialized user-source writer before deduplication and the partial unique index.
- Disable semantic search during full embedding regeneration.

## Verification

- `ak plan validate`: valid.
- `ak plan reindex --apply`: plan recognized with six phases.
- Red-team follow-up: GO.
- No application code changed during planning.

## Next steps

- Resolve whether planned workouts may start only from the active cycle.
- Begin Phase 1 preflight and database backups.
- Execute Phases 2-5, then data regeneration and full verification.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
