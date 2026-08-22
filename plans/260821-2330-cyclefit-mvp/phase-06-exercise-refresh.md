# Phase 6 — Exercise refresh

## Context links

- Parent plan: [`plan.md`](plan.md)
- Decision record: [`docs/IMPLEMENTATION_PLAN.md`](../../docs/IMPLEMENTATION_PLAN.md) — D3, brief §17, §20, §43
- Depends on: Phase 3 (progression + novelty hooks), Phase 5 (approved inspiration exercises)
- Blocks: nothing. Final MVP phase.

## Overview

- **Date:** 2026-08-21
- **Description:** Make the novelty dial mean something: interest and novelty scoring, rotation logic that keeps what works and refreshes what has gone stale, and an explanation UI.
- **Priority:** P2
- **Effort:** 8h
- **Implementation status:** pending
- **Review status:** not reviewed

## Key insights

- **Novelty never overrides safety** (brief §17, §25). Pain restrictions, equipment availability, training goals, recovery requirements, and progression rules all outrank the dial. This is enforced in `deriveAllowedActions`, so novelty cannot route around it.
- The dial changes **which rotation candidates are offered**, not whether safety applies. `consistent` → mostly established; `balanced` → occasional refresh; `fresh` → frequent accessory rotation; `experimental` → high variety while preserving important movement patterns.
- Brief §43 is the governing heuristic: successful compound movements → keep; stalled or disliked accessories → candidate for refresh; recent inspiration → candidate for introduction; pain-flagged → never auto-progressed.
- **Compounds are not rotated.** Replacing a working squat every fortnight destroys the progression signal the whole product depends on.
- The planner must **explain** refresh decisions (brief §43). An unexplained swap reads as the app being broken.
- Scores are derived from logged history, so they are honest by construction — no manual "interest" input to drift.

## Requirements

1. `user_exercise_preferences` per brief §20: `favorite`, `disliked`, `interest_score`, `novelty_score`, `times_performed`, `last_performed_at`, `last_suggested_at`, `notes`.
2. Score maintenance from logged history (times performed, last performed) and from suggestion history (last suggested).
3. Rotation candidate ranking honouring the four dial values.
4. Integration into `deriveAllowedActions` as `substitute_exercise` and `introduce_inspiration_exercise` candidates.
5. Explanation UI surfacing why an exercise was kept, refreshed, or introduced.
6. Safety precedence proven by test.

## Architecture

```
logged history + suggestion history
   ↓ updateExercisePreferences        (times_performed, last_performed_at, last_suggested_at)
user_exercise_preferences
   ↓ rankRotationCandidates(prefs, noveltyLevel, approvedInspiration, equipment)
ranked candidates
   ↓ deriveAllowedActions   ← safety filters applied AFTER ranking; blocked wins    (Phase 3)
substitute_exercise / introduce_inspiration_exercise actions (with reasonCode)
   ↓ plan review explanation UI
```

## Related code files

| Path | Action | Purpose |
|---|---|---|
| `src/server/db/schema/preferences.ts` | modify | Extend `user_exercise_preferences` to full §20 shape |
| `src/domain/exercises/interest.ts` | create | Interest + novelty scoring, pure |
| `src/domain/exercises/rotation.ts` | create | `rankRotationCandidates`, pure |
| `src/domain/progression/derive.ts` | modify | Consume ranked candidates; safety still wins |
| `src/server/services/preference-service.ts` | create | Score maintenance after sessions and suggestions |
| `src/features/reviews/refresh-explanation.tsx` | create | Why kept / refreshed / introduced |
| `tests/unit/rotation.test.ts` | create | Each dial value; compounds not rotated |
| `tests/unit/rotation-safety.test.ts` | create | Novelty never overrides pain/equipment/goal/recovery |
| `tests/integration/inspiration-in-plan.test.ts` | create | Approved inspiration reaches a plan |
| `docs/PRODUCT_SPEC.md` | modify | Grow novelty behaviour section |

## Implementation steps

1. **Extend preferences.** Full brief §20 columns; backfill `times_performed` / `last_performed_at` from existing logs so the feature is not cold on day one.
2. **Score maintenance.** After a session completes, update performed counts and timestamps. When a plan is drafted, record `last_suggested_at`. Both idempotent.
3. **Scoring.** `interest.ts`: interest from favorite/disliked plus engagement (completed vs skipped); novelty from recency and repetition. Pure, unit-tested, no clock reads inside.
4. **Rotation ranking.** `rankRotationCandidates` weights by dial value, includes approved inspiration exercises from Phase 5, excludes disliked and equipment-incompatible, and **excludes compounds from rotation** while allowing accessory rotation. Unit-test each dial value's characteristic behaviour.
5. **Progression integration.** Feed ranked candidates into `deriveAllowedActions` as `substitute_exercise` and `introduce_inspiration_exercise` candidates with reason codes. Safety filters run after ranking — a `blocked` action stays blocked regardless of rank.
6. **Explanation UI + docs.** Surface kept/refreshed/introduced with the reason code translated into plain language in the plan-review screen. Grow `PRODUCT_SPEC.md`.

## Todo list

- [ ] Extend `user_exercise_preferences` to full §20 + backfill from logs
- [ ] Score maintenance after sessions and after drafting
- [ ] Interest + novelty scoring (pure, unit-tested)
- [ ] `rankRotationCandidates` per dial value; compounds excluded from rotation
- [ ] Wire into `deriveAllowedActions`; safety precedence preserved
- [ ] Explanation UI + `PRODUCT_SPEC.md`

## Success criteria

- `consistent` produces few or no accessory swaps; `experimental` produces many while preserving movement-pattern coverage across the fortnight.
- Successful compound movements are never rotated out automatically.
- A pain-flagged slot receives no novelty substitution — the block wins over any rank (test).
- Equipment-incompatible and disliked exercises are never offered.
- An approved inspiration exercise from Phase 5 can appear in a generated plan (integration test).
- Every refresh decision has a user-readable explanation in the review screen.
- Movement-pattern coverage does not regress under `experimental`.
- `pnpm verify` + `pnpm test:integration` green.

## Risk assessment

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Novelty churns compounds, destroying progression | Medium | High | Compounds excluded from rotation by mechanics/classification; explicit test |
| `experimental` breaks movement-pattern coverage | Medium | Medium | Coverage check in `composePlan` validation; success criterion |
| Novelty routes around a safety block | Low | **Critical** | Safety applied after ranking in `deriveAllowedActions`; dedicated test |
| Cold-start with no history | High | Low | Backfill from logs; dial degrades to `consistent` behaviour when history is thin |
| Scores drift meaninglessly | Medium | Low | Derived from logged facts only; no manual interest input |
| Unexplained swaps read as bugs | Medium | Medium | Explanation UI is a success criterion, not a nice-to-have |

## Security considerations

- Preference notes are sensitive personal data: same handling as workout notes — not logged, not sent to AI unless whitelisted, length-capped.
- Preferences are strictly user-scoped; scoring reads only the owning user's history.
- Score maintenance runs server-side from logged facts; no client-supplied score is ever accepted.
- Rotation candidate lists are computed server-side; the client cannot inject a candidate exercise id into planning.

## Next steps

MVP acceptance review against `plan.md` §"Acceptance criteria" and brief §79. Phase 7 items (PWA
install, notifications, wger importer, model-evaluation dashboard, TanStack Virtual) stay non-goals
until a measurement justifies them.
