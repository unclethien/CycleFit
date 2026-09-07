---
type: tester
date: 2026-09-06
---

# Workout-frequency verification

## Summary

The bounded [frequency slice](../workout-frequency.md) is implemented and verified
locally. Availability and requested workouts are separate. OmniRouter remains the
AI planner; neither local research-model configuration nor knowledge publication
changed. Structured groups, per-set prescriptions and tempo remain pending.

## Findings and evidence

| Check                                                 | Final result                                                            |
| ----------------------------------------------------- | ----------------------------------------------------------------------- |
| `pnpm test`                                           | 125 files, 1,556 unit/DOM tests passed                                  |
| Explicit local test database, `pnpm test:integration` | 30 files, 497 tests passed                                              |
| `pnpm typecheck`                                      | Passed                                                                  |
| `pnpm lint`                                           | Passed                                                                  |
| Scoped Prettier and `git diff --check`                | Passed                                                                  |
| `pnpm build` (Turbopack)                              | Environment failure: worker port bind denied, including escalated retry |
| `pnpm exec next build --webpack`                      | Passed after final correction                                           |
| `pnpm exec serwist build`                             | Passed; nonfatal update-check config permission warning                 |
| Independent code review                               | Initial P1 corrected; re-review found no actionable issues              |

The review correction resolves null/omitted frequency to the available-day count
for new generation before the model, fallback and gates. Previously the prompt
requested that count but a null gate could accept fewer sessions. Four service
regressions now cover null/omitted underscheduling and unsupported empty pools.
Legacy stored-draft approval retains availability-only compatibility. No coverage
percentage or phone/live-browser verification is claimed.

Contract/persistence coverage proves 2–7 integer bounds, distinct-day validation,
omission-preserving writes, explicit null clearing, atomic refusal of incompatible
partial updates, and unchanged active prescriptions, sessions and recorded sets.
Planner coverage proves exact nonempty workouts in both week blocks, count-based
template selection, versioned allowlisted prompts, actionable unsupported cases,
and revalidation after preference changes. Empty candidates now refuse new
generation instead of storing an all-rest cycle that contradicts the default.

## Local database changes and recovery

Migration `0012_workout-frequency.sql` adds one nullable column and its check;
there is no profile backfill or cycle rewrite. Applied only to the verified
localhost:5433 `cyclefit_test` and `cyclefit` development databases. The latter
retained its existing profile with a null count. No TrueNAS/production migration.

Custom-format dumps were taken before migration/test resets and verified with
`pg_restore --list` (292 listing lines each). Private local recovery artifacts:

- Test: `/private/tmp/cyclefit-frequency-backup.RaKpur/cyclefit-test.dump`
- Development: `/private/tmp/cyclefit-dev-frequency-backup.YhJGzf/cyclefit.dump`

These dumps are outside the repository and temporary, not durable backups.
Restore was not exercised. Retain them until satisfied with local operation;
back up the deployment target separately before rolling out the migration.

## Scope and remaining work

- The user-approved `.claude/.ckignore` exception is local/gitignored and permits
  installed Next.js guides only; unrelated dependencies/build contents stay blocked.
- Existing research/docs and `structured-output.ts` changes were preserved.
- No new live AI calls, production writes, deployment, commit or pushed changes.
- All test/build processes launched for this slice completed; the pre-existing
  development server was not stopped or replaced.
- Whole-plan sweep keeps Phase 3's combined frequency/prescription/grounding gate
  open. The pre-existing Phase 2 frontmatter/table mismatch is recorded in the
  checkpoint and was not used to claim additional completion.

## Recommendations and unresolved questions

Next implementation boundary: generated exercise groups and versioned per-set
targets/tempo, preserving old drafts, snapshots and queued operations. Human
review remains required before publishing training knowledge. No new product
decision is needed for the completed frequency slice. Default Turbopack build
verification remains environment-blocked; webpack verification is not a claim
that the default build command succeeded.
