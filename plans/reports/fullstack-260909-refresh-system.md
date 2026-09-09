# Refresh system — implementation report

Plan: `plans/260909-0947-workout-refresh-and-enhancements/`
Phase: `phase-02-refresh-signals-eligibility-and-review-actions.md`
Status: completed

## What shipped

**Contract** (`src/lib/reviews/contract.ts`) — `REVIEW_METRICS_SCHEMA_VERSION = 2`;
`reviewRefreshSignalsSchema` (`role`, `tenureCycles` capped at
`MAX_TENURE_CYCLES = 9`, `skippedSessions`, `disliked`, `favorite`,
`interestScore`) spread into `reviewExerciseMetricsSchema`;
`UNREAD_REFRESH_SIGNALS` defaults `role: "compound"` so an envelope computed
without the reads offers to swap nothing; seven reason codes
(`refresh_due_tenure|_disliked|_skipped`, `refresh_not_due`,
`novelty_consistent`, `compound_preserved`, `no_refresh_candidates`);
`refreshProposalSchema` with `MAX_REFRESH_CANDIDATES = 5` and
`REFRESH_CANDIDATE_SOURCES`. A stored version-1 envelope fails `safeParse`, so
`loadReviewView` returns null and the screen offers "compute-review" — proven in
integration by downgrading a stored row in raw SQL.

**Domain** — `exercise-role.ts` (rank-1 pattern bucket ∩ load-carrying modality;
a bodyweight push-up is an accessory), `refresh-eligibility.ts`
(`classifyRefresh`: pain → compound → `consistent` → dislike → skips → tenure,
`TENURE_THRESHOLDS = { balanced: 3, fresh: 2, experimental: 1 }`,
`MIN_SKIPS_FOR_REFRESH = 2` plus the half-of-sessions test), `refresh-ranking.ts`
(inspirations before pool, truncated to five, cannot widen the pool it is given),
`refresh-offer.ts` (parse stored proposals for the gate and for candidate
stamping), `refresh-signals.ts`. `assembleAllowedActions` emits one
`refresh_exercise` per accessory (blocked or not) and none at all for a compound.

**Planner** — gate 13 covers `refresh` rows: cite the offer's own action id, be
an exercise that offer ranked, replaced exercise gone from every day, sets ≤ and
reps inside the offer, no duration; declining is legal. Prompt renamed to
`next-cycle-v2.ts` (`prompt_version` `next-cycle-v2`) with a `refresh` block
carried as one-line JSON inside an untrusted fence, absent when nothing is
offered. `createDeterministicNextCycle` applies `candidateIds[0]` deterministically;
`plan-diff` labels the arriving row "Refreshed for variety".

**Doubles** — fake gateway applies a candidate in `next_cycle_plan`, plus
`forged_refresh` (unranked, rep-counting pool pick so gate 13 fires rather than
gate 7) and `refresh_declined`; matching `e2e/support/model-stub.mjs` scenarios.

**IO** — `src/server/repositories/user-exercise-preferences.ts`
(`upsertPerformed`, `upsertInterest`, `stampSuggested`, `setFlags`,
`readForUser`); writers on session finish, inspiration decisions and review
stamping; `PUT /api/exercises/[exerciseId]/preference` taking
`{ favorite?, disliked? }` with mutual exclusion.

**UI** — review refresh cards with candidate rows ("3 × 8–12", "From your
inbox"/"From the library"), `review-dislike-<exerciseId>`, library
`exercise-favorite`/`exercise-disliked` via a shared `useExercisePreference`
that seeds `preferenceKeys.detail` and invalidates `reviewKeys.all`.

## Verification

- `npx tsc --noEmit`: clean. `pnpm lint`: clean.
- `pnpm prettier --check` over every touched file: clean.
- `pnpm vitest run --project unit --project dom`: 190 files, 2711 tests passed.
- Integration against `cyclefit_test_p2` only
  (`cycle-review`, `ai-next-cycle`, `exercise-preferences`): 58 tests passed.
- `e2e/refresh.spec.ts` written, not run (Playwright out of scope here).

## Ownership deviations

Files touched beyond the phase's list, each minimal:

- `src/server/services/deterministic-plan.ts` — where the engine draft actually
  lives (the phase named "or where the engine draft lives").
- `src/domain/planning/contract.ts` — `refresh` source and the gate's offer type.
- `src/server/ai/gateway/omnirouter-gateway.ts` — prompt import path only.
- `src/server/ai/prompts/next-cycle-v1.ts` renamed to `next-cycle-v2.ts`.
- `src/app/(app)/library/[slug]/page.tsx`, `src/features/exercises/*`,
  `src/lib/exercises/preference.ts` — the library toggle and its shared hook.
- `e2e/support/cycle-journey.ts` — `onboard()` novelty option and an
  `exerciseName` target, as the phase instructed (extend, do not copy).
- `src/lib/query/keys.ts` — `preferenceKeys` only.

Journey number: the phase said journey 34, but that number was already taken by
the stats journey when this phase wrote its own, so the refresh journey is 39 and
the phase file records the reason.

Database `cyclefit_test_p2` was created and migrated for the integration run;
`cyclefit_test` and `cyclefit_e2e` were never touched.

## Follow-ups

- Phase 5 appends one `after()` call each to `ai-next-cycle.ts` and
  `inspirations.ts`; both files are otherwise unchanged in shape.
- `e2e/refresh.spec.ts` still needs one real Playwright run.
