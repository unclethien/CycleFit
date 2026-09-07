---
type: tester
date: 2026-09-07
---

# Knowledge publication tooling verification

## Outcome

Completed the maintenance publication command under the
[accepted execution contract](../260824-1805-cyclefit-whole-app-implementation/workout-planner-knowledge.md).
No real knowledge publication, new schema, model call, generator integration,
production mutation, commit or push. Operator workflow and packet example live in
[the guide](../../docs/training-knowledge-publication.md).

## Acceptance and review

- Strict, bounded JSON input; default database-enforced read-only preview.
- Publication requires explicit mode, backup acknowledgement, completed review
  attestations, permitted reuse and exact provenance. These attestations do not
  authenticate professionals or verify backup recoverability.
- One transaction covers source permission changes, card creation, citations,
  approval and supersession. Batch failure rolls back; concurrent writers are
  serialized by bounded maintenance locks. Reads remain available.
- Identical replay is a no-op; stale replacements, changed review metadata and
  retired-version resurrection are rejected. Existing candidate APIs, stored
  hash format and current workout generation contracts are unchanged.
- Local spec review passed, followed by independent AgentKit code-reviewer and
  tester passes. Reviewer found uppercase UUID spelling could prevent reuse of
  an existing draft. Fixed with exact stored-content/citation comparison after
  a hash miss; immutable hashes remain untouched. Re-review found no blockers.
- Added tests for that compatibility edge, candidate/publication overlap and
  lock-timeout rollback. Independent tester verified the documented JSON example
  remains blocked, all its links resolve, native Node help works without app
  environment, and source/card/citation boundary probes behave correctly.

## Final verification

| Check                                                       | Result                               |
| ----------------------------------------------------------- | ------------------------------------ |
| Focused publication and existing knowledge DB tests         | 24 passed, 2 files                   |
| `pnpm test`                                                 | 1,600 passed, 129 files              |
| `env -u DATABASE_URL pnpm test:integration`                 | 525 passed, 32 files; 131.13 seconds |
| `pnpm lint` and `pnpm typecheck`                            | Passed                               |
| `pnpm exec next build --webpack && pnpm exec serwist build` | Passed; 89 precached URLs            |
| Prettier on changed implementation/test/docs files          | Passed                               |
| `git diff --check`                                          | Passed                               |
| `pnpm knowledge:publish --help`                             | Exit 0; documents read-only default  |
| `ak plan validate`                                          | Valid; local plan index refreshed    |

This is not a claim that the default Turbopack `pnpm verify` path, browser E2E,
phone behavior, production deployment or scientific content quality was tested.
Serwist emitted a nonblocking update-check/config-store permission warning after
successfully generating the service worker; no permission workaround was applied.

Initial integration access failed because sandbox networking blocked local
Postgres, not because an assertion failed. Retried with authorized local access.
An initial test typecheck required `NODE_ENV` in child-process environments;
corrected before the final passing runs. Input review also added strict UTF-8
decoding to prevent silently altered evidence text.

## Database and process safety

Before any integration reset, created a custom-format backup of `cyclefit_test`
at `/private/tmp/cyclefit-publication-backup.U9KYso/cyclefit-test.dump`, permissions
600, approximately 127 KiB; `pg_restore --list` verified archive readability.
This is not a full restore drill. Only the isolated test database was reset and
given synthetic fixtures; publication tests clean their knowledge tables.
No development or production data was published. No long-running server was
started; test/build processes completed. The backup is retained for recovery.

## Plan sync and next work

Re-read all seven parent phase statuses/acceptance headings and later-phase
assumptions. Only Phase 3's publication-tooling progress changed. Parent plan
remains in progress; the broader C acceptance checkbox stays open because real
reviewed content and baseline policies do not exist. Phases 4–7 have no new
consumer contract changes to apply. Earlier completed records and deferred phone
checks were preserved; pre-existing Phase 2 frontmatter/index discrepancies were
not rewritten as part of this tooling delivery.

Next: appraise actual candidate passages and source reuse, obtain qualified
review, then preview a real packet. Until that review exists, keep the corpus
unpublished and OmniRouter's workout-generation path unchanged. Grounded
generation, numeric policies and comparative evaluation remain later work.

## Remaining limitations

- No professional reviewer is currently available; tooling is not a substitute.
- Backup acknowledgement is operator-attested; ambiguous commit outcomes require
  state inspection before retrying.
- Exact 1 MiB acceptance and a real FIFO have no dedicated permanent unit tests;
  file-size limits and nonregular input rejection are tested, nonblocking open
  is explicit, and these are nonblocking test-coverage gaps.
- No unresolved implementation blocker remains after independent re-review.
