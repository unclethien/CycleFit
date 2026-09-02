# Phase 1 Preflight Baseline

Recorded: 2026-09-01.

## Worktree ownership

- Branch: `main`.
- Starting HEAD: `54b93439c47ae6b5a7a8f64dd18fc22c4d0cae8a`.
- Remote relation: one commit ahead of `origin/main`.
- The intentional Phase 1 code/docs/tests diff and all pre-existing plan/report
  edits remain owned by the user and must be preserved hunk by hunk.
- No Phase 2/3 remediation owner file was modified before this plan started.

Reproducible preservation snapshot at Phase 1 close:

- Tracked Phase 1 diff SHA-256:
  `75b797b541f9489e9bd9229045d705e11fb6a60a75919eab2371f8fc0e58dbdb`.
  Scope: `Dockerfile`, `README.md`, `docker-compose.yml`,
  `docs/BACKUP_RESTORE.md`, `docs/PWA.md`, `docs/TRUENAS_DEPLOYMENT.md`,
  `e2e/pwa.spec.ts`, `package.json`, `scripts/import-exercises.ts`,
  `scripts/restore.sh`, `src/app/sw.ts`, `src/server/env.ts`, and the three
  associated tracked unit-test files.
- Untracked Phase 1 file SHA-256 values:
  - `scripts/build-image.sh`:
    `afb1a6cd382515b667084615ba9a24c99101e91641c58eb9700d7316553215c7`
  - `tests/unit/node-cli-env-contract.test.ts`:
    `133e852c67d547cc3a8f12048c83c1f7fc55cbd880eefdc2cf572fba0b02b747`
  - `tests/unit/restore-script-contract.test.ts`:
    `f42f43361ae0d3e34fe0339b89ce45b0fa1a70b4e5e6ff27c09e14c3325af80d`
- Pre-existing tracked parent/Phase 3 plan-report diff SHA-256:
  `cee3a296cd21b33238fa930169f96c6e9a67c45e67f3faef865bd3a281a7e777`.
  Scope: the whole-app `plan.md`, its Phase 3 file, and
  `plans/reports/cook-260901-1233-phase-03-slice-d5-plan.md`.
- Untracked state records present: the completed Phase 1 plan, this active
  remediation plan, its handoff, and its planning journal.

## Database rollback inputs

Both source databases were dumped after confirming their exact names. Each
archive is non-empty, readable by PostgreSQL 17 `pg_restore`, and was restored
with `--exit-on-error` into an isolated scratch database. Scratch databases
were removed after verification.

| Database         | Backup                                                          |      Bytes | SHA-256                                                            | Restore proof                      |
| ---------------- | --------------------------------------------------------------- | ---------: | ------------------------------------------------------------------ | ---------------------------------- |
| Development      | `/private/tmp/cyclefit-dev-pre-remediation-20260901T2104.dump`  | 66,208,201 | `1394a9cbe8c6fa8a16e300d255b9acda19ed428e96d4bbba69789b964b5da5da` | 37 public tables; 3,240 exercises  |
| Integration test | `/private/tmp/cyclefit-test-pre-remediation-20260901T2104.dump` |    108,322 | `ecb6caa76d89fcc160aa28023c44a0fdd7377a451790f394a4296f3effe195c2` | 37 public tables; 6 migration rows |

## User-source inventory

- Development data contains zero `exercise_sources.kind = 'user'` rows, so no
  duplicate consolidation is currently required.
- Live FK owners of `exercise_sources.id`:
  - `exercises.source_id` (`ON DELETE SET NULL`)
  - `exercise_media.source_id` (`ON DELETE SET NULL`)
  - `external_references.source_id` (`ON DELETE CASCADE`)
- All three owners currently reference zero user-source rows.

## Embedding provider identity

- Primary and fallback model catalogs were reachable without logging endpoint
  URLs or credentials.
- The configured model was advertised by both catalogs.
- A one-item request was served by the primary endpoint and reported the same
  configured model identity with 4,096 dimensions.

## Locked policy

Planned workouts may start only from the user's active cycle. Draft,
completed, and archived cycles must be rejected as stale plan sources.

## Regression baseline

| Gate         | Result                         |
| ------------ | ------------------------------ |
| Unit/DOM     | 58 files, 688 tests passed     |
| Integration  | 21 files, 320 tests passed     |
| Chromium e2e | 30 tests passed across 6 specs |

Total: 1,038 tests passed. No failures or skips were reported. The Playwright
server stopped cleanly; port 3100 is free. OrbStack PostgreSQL remains on port 5433.

## Unresolved questions

None for Phase 1.
