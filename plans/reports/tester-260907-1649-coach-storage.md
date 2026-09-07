# Coach storage and plan provenance validation

## Summary

All executed checks passed. Added 29 contract tests and 29 real PostgreSQL
repository tests for the coach storage foundation. Full unit/DOM and integration
suites passed with zero failures or skipped tests.

## Results

| Command                                                                                 | Result | Files | Tests | Duration | Exit |
| --------------------------------------------------------------------------------------- | ------ | ----- | ----- | -------- | ---- |
| `pnpm exec vitest run --project unit tests/unit/coach-contracts.test.ts`                | PASS   | 1     | 29    | 0.09s    | 0    |
| `pnpm exec vitest run --project integration tests/integration/coach-repository.test.ts` | PASS   | 1     | 29    | 0.89s    | 0    |
| `pnpm test`                                                                             | PASS   | 130   | 1,663 | 9.56s    | 0    |
| `pnpm test:integration`                                                                 | PASS   | 34    | 572   | 126.57s  | 0    |
| `pnpm exec tsc --noEmit`                                                                | PASS   | —     | —     | —        | 0    |
| ESLint on both new test files                                                           | PASS   | 2     | —     | —        | 0    |
| Prettier check on both new test files                                                   | PASS   | 2     | —     | —        | 0    |

Full suites began 2026-09-07 at 16:55 local workspace time. Focused counts are
subsets of the full suite totals, not additional tests.

## Findings

- Strict message and plan contracts enforce text bounds, UUID references,
  request versions, revision/context presence, date/kind compatibility and
  draft-only edit references. Arbitrary model plan payloads, role overrides and
  extra mutation fields are rejected.
- Real database tests prove thread, cycle, draft, proposal and AI-run ownership;
  identical replay versus conflicting reuse; owner-scoped IDs; concurrent
  identical and distinct requests; one pending turn per thread; and one accepted
  completion without overwritten output.
- Deadline expiry persists on completion, a subsequent request and history read.
  Cancellation and deletion reject late output. History reads return the latest
  100 messages chronologically while preserving older stored messages.
- Plan request recording leaves cycle revision, schedule and draft approval
  unchanged; stale revisions fail, while previously recorded requests replay
  after the cycle revision advances.
- Thread deletion removes private chat and retains separate plan request metadata
  without chat text. Optional references detach on deletion. Account deletion
  cascades through private storage and preserves the other fixture account.
- New integration tests create isolated fixture accounts, use real database
  transactions without storage mocks, and clean only those accounts and their
  dependent rows. No fixture processes remain running.

## Environment and limits

Controller/provenance reported an initial sandbox `EPERM` connecting to the local
test database. The permitted escalation resolved that environment restriction;
this tester used escalation from its first database run. It is not a failed
assertion. The full database suite exited successfully after migration 0015.

Controller separately reported lint, typecheck, webpack and Serwist checks passing;
the standard Turbopack build hit a sandbox port-binding `EPERM`. Those build
results are controller evidence, not checks rerun by this tester.

No coverage collection, browser flow or live model call was requested. These
tests validate persistence and contracts, not the later conversation UI or model
context token budgeting.

## Recommendations

No failing checks require remediation. Preserve the full-suite results with the
implementation handoff and repeat affected checks if review changes behavior.

## Unresolved questions

None.
