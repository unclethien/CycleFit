# Accepted Phase 2 and Phase 3 Review Findings

This checklist is the traceability authority for the remediation plan. A row is
complete only when its named regression is green and the final review confirms
the failure scenario no longer reproduces.

| #   | Finding                                                | Phase | Required proof                                                           |
| --- | ------------------------------------------------------ | ----- | ------------------------------------------------------------------------ |
| 1   | Finalized sessions accept mutations/status reversal    | 2     | Integration race and post-terminal operation matrix                      |
| 2   | Expired auth has no same-user recovery path            | 3     | DOM + integration reauth/resume and cross-user refusal                   |
| 3   | Successful queue group can miss snapshot refresh       | 3     | Independent failed/successful group cold-start regression                |
| 4   | Set appliers lack modality/laterality validation       | 2     | Per-modality invalid-payload integration matrix                          |
| 5   | Planned start lacks day/exercise coherence             | 2     | Inactive-cycle, cross-day, mismatch, duplicate, missing, extra-row tests |
| 6   | Substitution accepts inactive/incompatible exercise    | 2     | Stale/inactive/modality/laterality rejection tests                       |
| 7   | Draft activation does not revalidate stored tree       | 2     | Retire/edit/race activation tests                                        |
| 8   | Bodyweight sets never snapshot known bodyweight        | 4     | Cached and queued-check-in capture tests                                 |
| 9   | Unilateral add/remove can persist a half-pair          | 4     | Dexie transaction failure and projection tests                           |
| 10  | History metadata is mutable and summaries incomplete   | 4     | Catalog-mutation, bodyweight, RIR/RPE history tests                      |
| 11  | History list remains stale after offline finish drains | 4     | DOM/e2e no-manual-reload regression                                      |
| 12  | Today lacks aggregate unsynced status/count            | 3     | Pending/sending/offline/failed/saved DOM matrix                          |
| 13  | Embedding taxonomy SQL loses equipment/patterns        | 5     | Generated SQL/projection and deterministic text tests                    |
| 14  | Embedding indexes/model identity are not enforced      | 5     | Permutation and mismatch tests                                           |
| 15  | Embedding requests have no bounded cancellation        | 5     | Timeout, fallback, caller-abort tests                                    |
| 16  | Valid custom names can produce an empty slug           | 5     | Unicode/punctuation creation and route tests                             |
| 17  | Workbook guard misses used columns beyond AF           | 5     | Extra header/data and missing trailing-column tests                      |
| 18  | User-created source acquisition races                  | 5     | Migration constraint + concurrent distinct-name creates                  |

## Final gate

- [x] All 18 rows have passing named proof.
- [x] Full unit/DOM, integration, build, and e2e gates pass.
- [x] Required migrations and embedding regeneration have verified backups.
- [x] No deferred Phase 3 scope is misreported as fixed.

Completion evidence: [Phase 6 verification report](../../reports/project-manager-260902-1219-phase-06-evidence.md).

## Resolved policy

- Planned sessions may start only from the active cycle.
