---
title: Equipment category data and profile lock-order research
date: 2026-09-02 20:04 CDT
status: complete
scope: D6 review findings; recommendation only
---

# Equipment Data and Profile Lock-Order Research

## Summary

Both findings are verified.

1. `0010` can categorize only rows that already exist. The documented fresh-deploy order runs all migrations before the workbook importer, and the importer inserts equipment without `category`; therefore a fresh install finishes with the imported equipment uncategorized.
2. Same-user onboarding and preferences saves can deadlock: preferences locks `user_profiles` then mutates `user_equipment`, while onboarding mutates `user_equipment` then locks `user_profiles`.

Recommended repair: add a NULL-only data migration for existing installations, make the importer assign/repair the same curated categories for future imports, and make both profile writers serialize on `user_profiles` before mutating `user_equipment`. Keep equipment validation before movement-pattern validation by separating read-only resolution from replacement.

## Evidence

### Equipment categories

- `drizzle/0010_categorise-equipment.sql:1-4` contains four unconditional-by-category `UPDATE`s. It has no future trigger/default/import hook and can affect only rows present when it runs.
- `drizzle/meta/_journal.json:75-80` records `0010` as the latest one-time migration.
- The fresh-install runbook executes `pnpm db:migrate` at `docs/TRUENAS_DEPLOYMENT.md:66-68`, then imports the workbook at lines 70-71.
- The importer builds values as `{ name, slug }` and uses `ON CONFLICT DO NOTHING` at `src/server/imports/exercise-database/importer.ts:416-424`; `category` is therefore NULL for newly inserted rows.
- This is currently documented, not incidental: `docs/EXERCISE_IMPORT.md:135` says import leaves category NULL, and `docs/DATA_MODEL.md:76-78` says categorization belongs to migration `0010` and later imports remain NULL.
- The well-formed import test clears `equipment` before every run (`tests/integration/exercise-import.test.ts:43-71`) but never asserts equipment categories, so it recreates the defect without detecting it.
- The unit drift guard reads only `0010` and checks category literals/counts, not slug-to-category equality, NULL preservation, or importer behavior (`tests/unit/equipment-presets.test.ts:23,40-65`).

### Transaction locks

- Preferences executes `UPDATE user_profiles` before `replaceUserEquipment` (`src/server/repositories/profile.ts:209-221`). The update locks the user's profile row; replacement then deletes/creates that user's equipment rows.
- Onboarding does the inverse: `replaceUserEquipment` at lines 257-262 precedes `UPDATE user_profiles` at lines 280-296.
- Concrete cycle for the same user with existing equipment:
  - onboarding deletes `user_equipment` and holds those row locks, then waits for the profile row;
  - preferences updates and holds the profile row, then waits while deleting the same equipment rows;
  - PostgreSQL detects the cycle and aborts one transaction.
- PostgreSQL 17 is the deployed major (`docker-compose.yml:74-77`). Its official locking documentation confirms that updates/deletes take conflicting row locks, row-lock deadlocks are possible, and consistent acquisition order is the primary prevention: <https://www.postgresql.org/docs/17/explicit-locking.html#LOCKING-DEADLOCKS>.
- `tests/integration/onboarding-route.test.ts:263-277` already pins the required validation precedence: if both slug kinds are unknown, equipment must be reported first. Existing route tests cover atomic rollback, but neither route suite controls lock interleaving.

## Recommendation

### 1. Give the category mapping durable migration and importer ownership

Do not edit historical migration `0010`.

1. In `src/lib/onboarding/equipment-presets.ts`, export one typed curated `category -> slugs` mapping (the existing 14/9/15/1 lists) plus a lookup helper. Keep unknown slugs mapped to `null`. Existing presets continue to consume the category names.
2. Add `drizzle/0011_backfill-equipment-categories.sql` with the same four exact-slug updates, each guarded by `category IS NULL`. This immediately repairs installations that already ran `0010` before importing and never overwrites non-NULL manual curation.
3. Add the corresponding `drizzle/meta/0011_snapshot.json` and `drizzle/meta/_journal.json` entry, following the data-only `0010` pattern (snapshot schema unchanged except metadata linkage).
4. In `src/server/imports/exercise-database/importer.ts`:
   - include the lookup result in new equipment insert values, fixing fresh installs;
   - retain the targeted `ON CONFLICT DO NOTHING ({ target: equipment.name })`, so the existing loud behavior for a different-name/same-slug collision is not weakened;
   - after insert, repair only rows whose `category IS NULL` and whose exact stored slug occurs in the curated mapping. This heals a pre-existing NULL row encountered by a later allowed import while preserving every non-NULL value.
5. Update `docs/EXERCISE_IMPORT.md` column J: known curated slugs receive the static category; unknown/new equipment remains NULL; an existing non-NULL value wins. Update `docs/DATA_MODEL.md` to name the importer plus NULL-only backfill as owners. `docs/TRUENAS_DEPLOYMENT.md` needs no new rollout ceremony: its existing build/stop/backup/migrate/start workflow is sufficient.

This split covers all states:

| State                                  | Repair owner         | Result                           |
| -------------------------------------- | -------------------- | -------------------------------- |
| Fresh install, migration before import | importer             | known slugs inserted categorized |
| Already broken install with NULL rows  | `0011`               | known exact slugs filled         |
| NULL row met by later import           | importer repair pass | known exact slug filled          |
| Manually curated non-NULL row          | both paths           | unchanged                        |
| Future/unrecognized equipment          | neither guesses      | remains NULL / “Other”           |

### 2. Serialize both saves profile-first without changing validation precedence

Refactor `src/server/repositories/profile.ts` so validation and mutation are distinct:

1. Resolve equipment slugs first in both saves; this is read-only.
2. In onboarding, resolve movement-pattern slugs second. This preserves the existing equipment-before-pattern error precedence.
3. Update/lock `user_profiles` before any delete/insert in `user_equipment` in both saves. The one profile row becomes the same-user serialization point.
4. Replace `user_equipment` using the already-resolved equipment IDs; do not resolve equipment a second time.
5. In onboarding, mutate `movement_restrictions` after profile and equipment, as today.

Canonical order:

```text
equipment validation -> [movement-pattern validation] -> user_profiles lock/update
  -> user_equipment delete/insert -> [movement_restrictions]
```

Prefer profile-first over changing preferences to equipment-first. It serializes the entire same-user save before the delete/insert replacement sequence, avoiding both the verified lock inversion and races between two concurrent equipment replacements. No generic deadlock retry is needed for this known cycle.

### Exact implementation files

- Create `drizzle/0011_backfill-equipment-categories.sql`
- Create `drizzle/meta/0011_snapshot.json`
- Modify `drizzle/meta/_journal.json`
- Modify `src/lib/onboarding/equipment-presets.ts`
- Modify `src/server/imports/exercise-database/importer.ts`
- Modify `src/server/repositories/profile.ts`
- Modify `tests/unit/equipment-presets.test.ts`
- Modify `tests/integration/exercise-import.test.ts`
- Modify `tests/integration/preferences-route.test.ts`
- Keep/verify `tests/integration/onboarding-route.test.ts` (the combined-invalid-slug assertion is the precedence gate; update only stale ordering comments if needed)
- Modify `docs/EXERCISE_IMPORT.md`
- Modify `docs/DATA_MODEL.md`

## Tests

1. `tests/unit/equipment-presets.test.ts`
   - Parse `0011` and compare the complete slug-to-category mapping with the exported runtime mapping, not counts alone.
   - Assert every `0011` statement includes `category IS NULL`.
   - Assert known lookup examples and that an unknown slug returns NULL.
2. `tests/integration/exercise-import.test.ts` against real PostgreSQL:
   - Fresh import: assert representative/all fixture equipment (`barbell`, `bench-flat`, `bodyweight`) has the mapped category.
   - Preinsert a known equipment row with NULL, import, assert importer repairs it.
   - Preinsert a known equipment row with a deliberately different non-NULL category, import, assert it is unchanged.
   - Re-run existing dry-run and forced-idempotency cases to ensure dry-run performs no taxonomy repair and import counts/dedupe behavior do not change.
3. `tests/integration/preferences-route.test.ts` against two real pool connections:
   - Seed existing user equipment, hold that user's `user_profiles` row `FOR UPDATE`, then start both `saveOnboarding` and `savePreferences`.
   - After the repository's established 300 ms blocked interval, assert neither save settled.
   - From a second probe transaction with a short local `lock_timeout`, acquire `FOR UPDATE` on the user's existing `user_equipment` rows. This succeeds only when both pending writers are waiting on profile before touching equipment; the old onboarding order makes the probe time out.
   - Roll back the probe, release the profile holder, await both saves, and assert both complete without `40P01`; final shared profile/equipment values correspond to one serialized last writer, not a mixed replacement.
   - Ensure `finally` rolls back/releases holders and awaits pending promises so the suite cannot leak locks.
4. Keep `tests/integration/onboarding-route.test.ts:263-277` green to prove equipment-before-movement-pattern validation precedence.
5. Focused verification: unit equipment test, import integration test, onboarding/preferences integration tests; then `pnpm lint` and `pnpm typecheck`. Broaden to the full integration suite because `profile.ts` is a shared repository.

## Risks

- **Backup/rollback:** follow `docs/TRUENAS_DEPLOYMENT.md:220-223` and `docs/BACKUP_RESTORE.md` before `0011`. The migration is additive data repair, not a schema change. Old application/importer code can read the filled text values, so application rollback is compatible. Do not implement an inverse migration that blindly NULLs categories: it cannot distinguish repaired rows from later/manual curation. Restore the pre-migration backup if exact data rollback is required.
- **Release ordering:** ship the importer and `0011` together. Existing installs are repaired by migration; fresh installs are fixed by the importer because migrations still precede import. Rolling back only code leaves compatible categorized data.
- **Manual curation:** both SQL and importer repair must use `category IS NULL`; never use an unconditional conflict update. Exact slug matching avoids assigning by fuzzy name.
- **Mapping drift:** SQL cannot import TypeScript, so duplication is unavoidable. The exact-map unit assertion must fail if runtime and migration lists diverge.
- **Unknown future rows:** leaving them NULL is intentional and preserves the current “Other” UX; do not infer categories from names.
- **Profile invariant:** profile-first serialization assumes registration has created one `user_profiles` row, as repository comments and integration fixtures state. Have the update return/check that row if implementation wants this invariant to fail loudly rather than silently write equipment without a mutex.
- **Test flakiness:** `Promise.all` alone is not a credible deadlock regression. Use controlled holder/probe connections and local `lock_timeout`; always clean them up.

## Unresolved Questions

None. The required category mapping, precedence, deployment order, and profile-row invariant are already recorded in code/docs/tests.

Status: DONE
Summary: Verified both root causes and specified a NULL-preserving migration/importer repair plus profile-first transaction serialization with deterministic regression tests.
Concerns/Blockers: None.
