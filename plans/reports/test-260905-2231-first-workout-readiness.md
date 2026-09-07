# First-workout readiness

## Summary

Read-only readiness check; no application, configuration, workbook, or database
changes. Spreadsheet reference reviewed as an example, not an import request.
Existing uncommitted work preserved.

## Verification

- `pnpm typecheck`: passed.
- `pnpm exec vitest run --project unit --project dom tests/unit/set-entry.test.ts tests/dom/exercise-card-prescription.test.tsx`:
  34 passed, 2 files, no failures or skips, 859 ms.
- Tests cover prefill precedence and cached-snapshot prescription rendering;
  they do not establish physical-device offline readiness.
- Local database inspected in read-only transactions. Account-specific workout
  state is omitted from this repository record. This inspection does not certify
  a real completed workout or authorize replacing an existing cycle.
- Existing dev server remains on port 3000, PID 2916. No new server started.
- Current app origin is HTTP localhost. Development mode has no service worker.
  A phone offline test requires a production build at an appropriate stable
  HTTPS origin; changing passkey origin requires deliberate setup.
- Full release verification, integration, e2e, and physical-device checks were
  not rerun in this inspection. Earlier reported release-verification failures
  are not resolved by this focused pass.

## Reference compatibility

The supplied workbook's Program sheet demonstrates weekday scheduling, planned
rest, supersets/circuits, timed cardio, tempo notes, and differing rep targets
within one exercise. Meal-plan content is outside this task.

The current planning contract supports fourteen days, exercise groups, rep
ranges, load/duration/distance targets, rest periods, and notes. It does not
represent a separate planned rep/load target for each set or structured tempo.
Notes can retain instructions, but do not provide exact per-set prefill or
tempo timing. The example contains incomplete/ambiguous prescriptions, so a
future exact import must not silently invent missing values or exercise matches.

Evidence: `src/lib/cycles/plan-input.ts`, `src/lib/workouts/set-entry.ts`,
`tests/unit/set-entry.test.ts`, `tests/dom/exercise-card-prescription.test.tsx`,
README local-development and passkey instructions, and the supplied workbook.

## Next checks

1. Review the existing cycle in `/plan`; do not replace or activate a different
   schedule based only on a reference workbook.
2. Confirm the phone-accessible deployment/origin before changing hosting or
   passkey configuration.
3. On the installed production PWA, open Today online and confirm plan readiness.
4. Log the first actual workout offline, check timer after a three-minute screen
   lock, reconnect, and verify sets synchronize once with no loss.
5. Check previous-performance display when an exercise is repeated; do not
   manufacture completed history in the real account to satisfy this check.

## Unresolved questions

- Is a phone-accessible HTTPS CycleFit deployment already available?
