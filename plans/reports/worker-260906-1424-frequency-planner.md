# Workout frequency planner slice

Status: DONE

## Changes

- `src/domain/planning/workout-schedule.ts`: validates explicit schedules and chooses the requested number of first-week dates before template rotation. Exhaustive subset selection minimizes squared circular gaps; ties keep earliest offsets. No physiological defaults changed.
- `src/domain/planning/template-first-cycle.ts`: rotation follows scheduled count; mirrors the week; explicit requests that cannot fill a workout produce an actionable `UnsupportedScheduleError`.
- `src/domain/planning/validate-first-cycle.ts`: gate 2 enforces explicit frequency separately in offsets 0–6 and 7–13, rejects empty requested workouts, and reuses those checks for stored-draft approval. Null/omitted frequency preserves legacy approval behavior.
- `src/server/ai/prompts/first-cycle-v1.ts`: exported version is now `first-cycle-v2`; existing module path is retained. Named profile projection includes resolved frequency, and instructions require exact counts in both weeks.
- `src/server/services/first-cycle-generation.ts` and `src/app/api/cycles/generate/route.ts`: new generation resolves null/omitted frequency to the distinct available-day count before both model/fallback planning and validation. Unsupported schedules return a descriptive 409 without replacing a waiting draft. Genuine template gate failures still throw `TemplateRejectedError`; active-cycle guard remains in place.

## Verification

- 111 passing tests across workout-schedule, template-first-cycle, first-cycle-prompt, validate-first-cycle, fake-gateway, first-cycle-generation, and omnirouter-gateway unit suites.
- 2 passing first-cycle-generation-route unit tests.
- Exhaustive schedule fixture exercises all weekday subsets, all supported requested counts and all seven cycle start weekdays; also checks duplicate/reordered availability invariance.
- `pnpm exec tsc --noEmit`: passed.
- Scoped ESLint across all changed planner, service, route and test files: passed.
- Unit service/route checks isolate IO with test doubles; no database or live API operations occurred.
- Installed Next.js route guide was read before route edits.
- Follow-up requirement alignment: added four service tests for null/omitted default frequency, proving underscheduled AI output is rejected and replaced with exactly the default count in both weeks, unfillable defaults produce an actionable refusal, and shared nullable profile state is not mutated. All 47 tests across service, route, validator and fake-gateway suites passed after that change; scoped ESLint passed again.

## Integration notes

The parent owns shared profile/schema/persistence/UI changes, final integrated review, documentation and plan synchronization. Existing unrelated modifications were preserved. Null/omitted profiles retain legacy approval behavior and direct template helper behavior. New generation always supplies a resolved count to the model, fallback and gates, so unfillable default schedules produce an actionable refusal too. No schema version bump is needed for the generated payload because its structure is unchanged.

Unresolved questions: none.
