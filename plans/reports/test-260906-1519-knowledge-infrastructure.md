---
type: tester
date: 2026-09-06
---

# Training-knowledge infrastructure verification

## Summary

Implemented the [storage/retrieval checkpoint](../260824-1805-cyclefit-whole-app-implementation/knowledge-infrastructure.md).
Public-source metadata, stable cards, immutable versions and citation links live
in existing PostgreSQL. Maintenance writers create drafts only. No approval
command, API, corpus import or generator integration. Development corpus is empty.

## Checks

| Check                                                          | Result                                                                   |
| -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Focused unit / PostgreSQL tests                                | 9 / 10 passed                                                            |
| Full unit/component suite                                      | 128 files, 1,582 tests passed; 12.03 seconds                             |
| Full integration suite                                         | 31 files, 511 tests passed; 115.31 seconds                               |
| Typecheck / lint / touched-source formatting / diff whitespace | Passed                                                                   |
| Webpack build + Serwist                                        | Passed; 89 precache URLs / 1.61 MB                                       |
| Migration repeat invocation                                    | Passed; second invocation had no pending changes                         |
| Review                                                         | Local spec, code and threat-boundary review; no independent-agent review |

Default Turbopack was previously environment-blocked on port binding; this is
not a claim that `pnpm verify` passed. Serwist emitted a nonfatal local
update-check permission warning. No coverage percentage, new browser/phone test,
deployed-provider check or restore drill is claimed.

## Verified boundaries

- Empty/draft-only corpus returns no evidence and a warning. Source inspection
  confirms no generator/route/script calls the new service.
- Concurrent draft insertion deduplicates exact content and allocates sequential
  versions. Source conflicts reject; missing-source writes roll back card identity.
- Approval requires active, reuse-permitted cited sources and review metadata;
  future review dates reject. Test attestations are explicitly synthetic.
- Wrong population, goal, experience/topic, medical-only scope, missing required
  facts and excluded context do not retrieve. One blocked citation rejects the
  entire card. Retirement/retraction takes effect on the next read.
- Provenance/content and approved attestations are immutable; one approved
  version per card, terminal retirement, no late approved citations.
- Ranking/ties are deterministic; cards retain limitations and locators within
  count/character bounds. Unknown versions and malformed references fail closed.
  Corpus-capacity overflow is explicit; DB errors are distinct from empty results.

## Failures corrected

Initial run: six retrieval cases failed because arrays expanded into SQL tuples,
including an invalid empty context tuple. Explicit parameter binding fixed it.
The next run exposed JSON-containment precedence (`boolean -> unknown`);
parentheses corrected it. Seven tests then passed; the remaining budget fixture
was smaller than the contract minimum. A larger synthetic passage now exercises
the exact-size boundary. No product limit or existing assertion was weakened.

AgentKit's plan pointer initially failed on sandbox access to `.git`; the same
command succeeded with approved escalation. Skill code was not changed.

## Migration and recovery

[Migration 0014](../../drizzle/0014_training-knowledge-storage.sql) creates only
new tables, enums, indexes and provenance triggers. No existing user/profile/
workout rows are updated. Applied to verified local `cyclefit_test` and
`cyclefit` databases on localhost:5433, not TrueNAS/production.

Before migration/test resets, custom-format dumps were taken at
`/private/tmp/cyclefit-knowledge-backup.sydFfH/`: `cyclefit.dump` and
`cyclefit-test.dump`. Both catalogs passed `pg_restore --list`, 292 lines each.
These private temporary files are not durable backups; restore was not exercised.
Keep additive tables on rollback; no published corpus depends on them.

## Scope and remaining work

No model/credential/network changes, AI calls, research imports, publication,
deployment, commit or push. Prior dirty work and the existing development server
were preserved. All owned test/build subprocesses completed.

Whole-plan reconciliation leaves Phase 3 and composite C/E/F gates open:
qualified review, publication workflow, reviewed baseline policy, grounded
generation and comparative evaluation remain pending. Completed phase records
and the existing Phase 2 frontmatter/table discrepancy are unchanged. Phase 4/5
still require reviewed policy and real history, not these fixtures.

## Unresolved questions

No product choice blocks this infrastructure. A qualified reviewer and an
explicit publication workflow are still required before approving real
health-sensitive guidance. Review metadata records an attestation, not verified
credentials. Context mapping and failure handling belong to later integration.
