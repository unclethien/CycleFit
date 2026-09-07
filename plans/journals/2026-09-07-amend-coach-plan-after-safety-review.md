---
title: Amend coach plan after safety review
date: 2026-09-07
summary: Closed three plan contract gaps; independent re-review reports ready for implementation.
---

# Amend coach plan after safety review

## Context

User approved correcting the readiness review before implementation. Existing
AI Coach/plan-controls scope and four-package sequence retained.

## Changes

- Explicit original plan revision/date from snapshot through offline replay, with
  conservative legacy handling and owner-confirmed recovery.
- Deterministic complete target permissions, separate user-entered provenance and
  anti-compounding keyed to actual workout evidence.
- Coach-specific 45-second total deadline, output/input caps, cancellation and no
  automatic failed-inference retry; existing planner defaults unchanged.
- Parent Phase 4/5 ownership reconciled. Provisional effort now 10–16 days rather
  than 8–12; milestone date unchanged.

## Verification

Independent reviewer returned READY at plan level with all three findings closed.
Both plan format checks and whitespace checks pass. All 75 local links in 12
reviewed documents resolved before the recheck report filename was corrected to
match the actual 16:37 session clock. No implementation/test-suite/DB/live-model
claim; no new runtime process. AgentKit local index refreshed with sandbox escalation.

## Next

Implement package 1 with compatibility tests and backup before schema changes.
Actual recovery, permission and runtime behavior remain release test obligations.
AgentWiki publish skipped.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
