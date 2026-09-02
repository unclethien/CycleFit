---
title: "Fix Phase 2 and Phase 3 review findings"
description: "Repair knowledge-base correctness, workout integrity, offline recovery, and history fidelity before Phase 4."
status: completed
priority: P1
effort: "7-10d"
branch: main
tags: [bugfix, backend, frontend, database, auth, critical]
blockedBy: []
blocks: [260824-1805-cyclefit-whole-app-implementation]
created: 2026-09-01
---

# Fix Phase 2 and Phase 3 Review Findings

## Overview

Close every accepted Phase 2/3 review finding without changing the ten public
workout operation kinds. Protect finalized history first, then repair offline
recovery, workout semantics, knowledge-base generation, and affected data.

## Scope

- In scope: all accepted P1/P2 findings plus the user-source provenance race.
- Out of scope: AI first cycle, rescheduling, D6 polish, TrueNAS deployment,
  physical-device testing, and new workout features.
- Preserve the intentional Phase 1 worktree changes; reconcile overlapping
  env, Compose, and deployment-doc hunks instead of replacing them.

## Phases

| #   | Phase                                                                                          | Status    | Depends on |
| --- | ---------------------------------------------------------------------------------------------- | --------- | ---------- |
| 1   | [Preflight and Regression Baseline](./phase-01-start.md)                                       | Completed | —          |
| 2   | [Enforce Server Write Invariants](./phase-02-enforce-server-write-invariants.md)               | Completed | 1          |
| 3   | [Repair Offline Recovery and Sync UI](./phase-03-repair-offline-recovery-and-sync-ui.md)       | Completed | 2          |
| 4   | [Preserve Workout and History Semantics](./phase-04-preserve-workout-and-history-semantics.md) | Completed | 2, 3       |
| 5   | [Harden Exercise Knowledge Base](./phase-05-harden-exercise-knowledge-base.md)                 | Completed | 1          |
| 6   | [Regenerate Data and Verify](./phase-06-regenerate-data-and-verify.md)                         | Completed | 2-5        |

## Design Decisions

- Lock owning session/cycle rows before validating mutable children.
- Planned workouts may start only from the user's active cycle.
- Keep operation kinds; new payload/snapshot fields stay optional/defaulted.
- Use additive history snapshot columns and one partial source index.
- Disable semantic search while regenerating the embedding corpus.

Finding traceability: [accepted review findings](./reports/accepted-review-findings.md).
Adversarial review: [red-team review](./reports/red-team-review.md).

## Success Criteria

- [x] Terminal workouts reject every later mutation and status reversal.
- [x] Server rejects incoherent plan, modality, laterality, substitution, and activation data.
- [x] Reauthentication, per-group refresh, Today status, and history converge automatically.
- [x] Bodyweight/unilateral work remains durable; history preserves performed metadata and effort.
- [x] Embeddings/import/custom slugs/user provenance satisfy their documented contracts.
- [x] Migrations, full tests, production build, e2e, and required data repair pass.

## Policy Decision

- Planned workouts may start only from the active cycle; draft, completed, and
  archived cycles are stale plan sources and must be rejected.
