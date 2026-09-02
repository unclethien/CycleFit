---
phase: 6
title: "Regenerate Data and Verify"
status: completed
priority: P1
effort: "1d"
dependencies: [2, 3, 4, 5]
---

# Phase 6: Regenerate Data and Verify

## Overview

Apply migrations safely, regenerate affected vectors, run all quality gates,
and reconcile only the smallest owning plan records.

## Requirements

- Backups precede migrations and corpus replacement.
- Focused tests precede full unit/DOM, integration, build, and e2e.
- Completed Phase 2 records remain immutable; update only current authority.

## Architecture

Roll out nullable history schema, compatible readers/writers, null audit, then
constraints. Roll out the compatible source writer before its unique index.
Disable semantic search while corpus rows may be mixed; use full `--all`
regeneration because old hashes describe incomplete inputs.

## Related Code Files

- Execute: migrations created in Phases 4 and 5
- Execute: embedding backfill through the package command with `--all`
- Verify: all touched unit, DOM, integration, migration, and e2e suites
- Modify if evidence changed: whole-app `plan.md` and current Phase 3 record
- Do not retro-edit the completed Phase 2 phase file

## Implementation Steps

1. Reconfirm backups; review migration SQL for FK coverage, deterministic
   backfills, destructive statements, index locks, and old-writer compatibility.
2. Apply only nullable history Migration A to isolated DB, deploy compatible
   writer/read fallback, audit nulls, then apply constraint Migration B.
3. Deploy the advisory-lock user-source writer before the maintenance
   deduplication/index migration; ensure old writers are drained during the lock.
4. Set `ENABLE_EMBEDDINGS=false`; separately back up `exercise_embeddings`.
5. Run full regeneration; verify one correctly dimensioned configured-model row
   per active exercise and taxonomy-bearing samples.
6. Keep embeddings disabled if any batch/model/coverage check fails.
7. Run focused tests, format, lint, typecheck, unit/DOM, integration, supported
   production build, and full Playwright e2e.
8. Cover expired-session resume, independent-group cold start, unilateral/bodyweight
   durability, and history convergence at the narrowest stable level.
9. Check every row in `reports/accepted-review-findings.md` against named passing
   proof; unresolved rows block completion.
10. Review diff for secrets, unrelated edits, migration order, compatibility,
    and stale plan claims.
11. Update parent/current Phase 3 status only from verified evidence; retain
    deferred AI/D6/reschedule/hardware scope.

## Todo List

- [x] Migrations reviewed, backed up, applied, and verified.
- [x] Embedding corpus regenerated and coverage checked.
- [x] Focused and full quality gates pass.
- [x] Offline/history regression journeys pass.
- [x] Diff and plan consistency reviews pass.

## Success Criteria

- [x] No accepted finding remains reproducible.
- [x] No queued work is lost or delivered under another user.
- [x] Corpus, history snapshots, and source singleton satisfy database checks.
- [x] Full verification is green without hidden/weakened tests.

Verification: [Phase 6 completion evidence](../reports/project-manager-260902-1219-phase-06-evidence.md).

## Risk Assessment

Regeneration is resumable but mixed mid-run; keep search disabled until complete.
Rollback order is constraint/index first, then old application writers. Never
drop captured history columns or deduplicated source data.

## Security Considerations

Scan diff/handoff for secrets; exclude private endpoints and user/passkey data.
