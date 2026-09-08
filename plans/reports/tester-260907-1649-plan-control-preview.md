# Rest-day and plan-control preview checkpoint validation

## Summary

The first controls checkpoint passes its focused and full regression checks.
Added 42 pure rotation tests and 44 real PostgreSQL/service/route tests. Also ran
the snapshot agent's three concurrent database-view tests and formatted that file
under controller authorization.

This checkpoint covers deterministic previews and consistent reads. It does not
claim plan application, replacement approval, offline recovery, UI or device
acceptance is complete.

## Results

| Command or scope                                           | Result | Files | Tests | Duration | Exit |
| ---------------------------------------------------------- | ------ | ----- | ----- | -------- | ---- |
| Rotation unit tests, final focused rerun                   | PASS   | 1     | 42    | 0.09s    | 0    |
| `pnpm test`                                                | PASS   | 131   | 1,705 | 8.69s    | 0    |
| `pnpm test:integration`                                    | PASS   | 36    | 619   | 121.66s  | 0    |
| Final affected integration rerun after query serialization | PASS   | 4     | 94    | 13.38s   | 0    |
| TypeScript check                                           | PASS   | —     | —     | —        | 0    |
| Focused ESLint                                             | PASS   | 2     | —     | —        | 0    |
| Final Prettier check                                       | PASS   | 3     | —     | —        | 0    |

No tests failed or were skipped. Focused counts are subsets of full-suite totals.
The full unit/DOM suite started at 17:14:48, full integration at 17:15:21 and final
affected integration at 17:17:32 on 2026-09-07 in the workspace's local time.

Final affected integration command:

```sh
pnpm exec vitest run --project integration tests/integration/workout-snapshot-consistency.test.ts tests/integration/workout-snapshot.test.ts tests/integration/workout-prescriptions.test.ts tests/integration/plan-control-preview.test.ts
```

## Findings

- Rotation tests cover every position in both plan weeks and 2–7 weekly workouts,
  retaining day IDs, workout order, count, date bounds and input immutability.
  The nearest future rest stays within offsets 0–6 or 7–13. Tests include no
  future rest, already-rest dates, invalid calendars/schedules and affected starts.
- Calendar-only date tests cross spring/fall DST dates, leap day and year end.
  Consecutive-run expectations include preceding runs, a run crossing the block
  boundary and a run ending on cycle day 13. All moved unavailable workout dates
  are reported without treating a moved rest day as a workout.
- Preview integration tests use real owner-scoped records, prescriptions and
  groups. Only route authentication and the clock use controlled test seams.
  Plans, prescriptions, equipment, profiles, sessions and request storage remain
  unchanged across previews. Fixture cleanup removes only test-owned records.
- Reset rejects active, completed and abandoned sessions, including zero-log
  sessions. Prior-cycle history remains intact and does not block an untouched
  current cycle. Rotation rejects starts in moved days while allowing unaffected
  workouts to retain their history.
- Repeated previews have stable context hashes; availability, equipment, active
  restrictions, recovery preference and prescription changes alter the hash.
  Stale revisions fail explicitly. Local today uses the profile timezone.
- Route checks cover authentication, ownership concealment, UUID rejection,
  strict input/revision validation, caller-forged mappings/context, malformed
  JSON, actual-byte size enforcement, rate limits, retry headers and `no-store`.
- Real concurrent snapshot checks preserve a single committed view across
  rotation, archive/replacement activation, group/prescription edits and changes
  to session history, bodyweight, profile and exercise names.

## Environment and follow-up checks

Database tests used the existing permitted escalation for localhost connectivity.
No connection failures occurred in this checkpoint's test runs.

Initial focused and full integration runs reported the PostgreSQL driver's
same-client concurrent-query deprecation. The controller serialized snapshot and
prescription reads while the full suite continued. After source settled, the four
affected suites passed with **no deprecation warnings**. Full-suite counts are
therefore paired with this final focused verification of the subsequent change.

Prettier initially identified formatting in the preview and snapshot consistency
tests; formatting was corrected and the final three-file check passed. Controller
separately confirmed full formatting, lint, typecheck, webpack and Serwist checks
passed; this tester did not independently rerun the production build.

## Recommendations

Retain preview-only behavior until the accepted apply and offline recovery gates
are implemented and verified. No failing checks require remediation for this
checkpoint. Coverage collection, live model calls and device tests were not run.

## Unresolved questions

None for this checkpoint. All started test processes exited; the database test
slot is released.
