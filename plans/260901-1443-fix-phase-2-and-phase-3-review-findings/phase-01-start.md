---
phase: 1
title: "Preflight and Regression Baseline"
status: completed
priority: P1
effort: "0.5d"
dependencies: []
---

# Phase 1: Preflight and Regression Baseline

## Overview

Protect the intentional Phase 1 diff and establish database, provider, and test
baselines before any schema or data change.

## Requirements

- Preserve every existing user change; merge overlapping hunks deliberately.
- Back up development and test databases before migrations or bulk updates.
- Do not commit, push, deploy, or run physical-device tests in this plan.

## Architecture

Reuse the operation ledger, per-user Dexie database, snapshot contract, Drizzle
migrations, and embedding backfill. Add no generalized sync/history framework.

## Related Code Files

- Read: `AGENTS.md`, `docs/PRODUCT_SPEC.md`, `docs/DATA_MODEL.md`
- Read: `docs/OFFLINE_SYNC.md`, `docs/EXERCISE_IMPORT.md`
- Read: `plans/260901-1356-fix-phase-1-review-findings/plan.md`

## Implementation Steps

1. Record branch, HEAD, status, and intentional changed/untracked files.
2. Back up dev/test databases; verify dumps are non-empty and restorable.
3. Inspect duplicate `kind='user'` sources and every FK owner.
4. Probe the embedding endpoint's reported model without logging secrets.
5. Resolve the active-cycle start policy before Phase 2 changes that predicate.
6. Run baseline unit/DOM, integration, and e2e suites.

## Todo List

- [x] Worktree ownership snapshot recorded.
- [x] Database backups verified.
- [x] Source-reference and served-model inventories recorded.
- [x] Active-cycle policy decided.
- [x] Baseline tests green.

## Success Criteria

- [x] Every data-changing phase has a verified rollback input.
- [x] No Phase 1 change is reverted or silently replaced.

## Risk Assessment

If overlapping Phase 1 intent cannot be preserved, stop for user direction.

## Security Considerations

Never print database URLs, embedding keys, endpoint secrets, or passkey data.
