# Phase 2 Server-Write Invariant Verification

Recorded: 2026-09-01.

## Outcome

Accepted findings 1, 4, 5, 6, and 7 are resolved. The server now serializes
session-tree mutations on the owned parent session, treats terminal state as
irreversible, validates workout measurements against canonical exercise
metadata, accepts planned starts only from the active cycle and exact day tree,
restricts substitutions, and revalidates persisted drafts before activation.

The ten public workout operation kinds and ledger dispatcher/repository were
not changed.

## Invariant Proof

| Finding                                       | Implemented boundary                                                                                                                                                                           | Regression proof                                                                                                                      |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Finalized sessions accepted later writes      | Every session-tree applier resolves ownership, locks the parent session `FOR UPDATE`, requires `active`, and retains status-qualified terminal writes.                                         | All eight session mutations after both terminal states; blocked set-versus-finish race.                                               |
| Set appliers accepted incoherent values       | Shared server validator enforces modality fields, laterality, immutable row side, effort scale, and load-unit coherence after locking canonical rows.                                          | Per-modality invalid matrix, side-reclassification cases, effort replacement, and concurrent canonical-metadata update.               |
| Planned starts trusted client trees           | Owned cycle is locked and must be active; exact day exercise IDs, positions, set numbers, and sides are compared with stable canonical rows. Ad-hoc starts require active canonical exercises. | Draft/completed/archived, missing/extra/duplicate/cross-day/mismatched exercises, exact set-tree, inactive catalog, and ad-hoc cases. |
| Substitution accepted stale/incompatible rows | Original and candidate canonical rows are shared-locked in sorted ID order; candidate must be active with the same modality and laterality.                                                    | Missing, inactive, modality-mismatch, and laterality-mismatch cases.                                                                  |
| Activation trusted persisted drafts           | Owned draft cycle is locked; all 14 stored days are reconstructed and schema-validated; stored group/exercise/group positions, targets, and active canonical rows are rechecked.               | Missing day, rest-day, cross-day group, stored-position, target, retired-exercise, and retirement-race cases.                         |

Ownership-safe error behavior remains unchanged: absent and cross-user targets
return `not_found`/404, while terminal and coherence conflicts return 409.
Offline lost-response replay still applies once through the existing ledger.

## Verification Gates

| Gate                         | Result                                                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| TypeScript                   | `pnpm typecheck` passed.                                                                                            |
| Targeted lint and formatting | ESLint and Prettier passed on all Phase 2 implementation, fixture, and regression files; `git diff --check` passed. |
| Unit/DOM                     | 58 files, 688 tests passed.                                                                                         |
| Full integration             | 21 files, 375 tests passed.                                                                                         |
| Focused lock/order gate      | 2 files, 116 tests passed.                                                                                          |
| Production compilation       | Next.js webpack production build passed, followed by Serwist generation (74 precached URLs, 1.43 MB).               |
| Independent verification     | Tester reported no concerns and separately passed the affected integration, route, type, lint, and diff checks.     |
| Independent code review      | Three findings were fixed; re-review reported no remaining findings.                                                |

The default Turbopack build was attempted twice and stopped before application
compilation because this execution environment denied an internal PostCSS
worker permission to bind a port. The installed Next CLI's supported
`--webpack` production path compiled, typechecked, prerendered, traced, and
completed successfully. This is an environment limitation, not an application
failure.

## Scope Notes

- No schema or data migration was added in Phase 2.
- The verified pre-remediation database backups from Phase 1 remain unchanged.
- Phase 3 and later accepted findings remain pending and are not represented as
  fixed by this report.
