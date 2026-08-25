# Phase 3 Slice C1 — onboarding, the manual cycle builder, and the check-in

Planned 2026-08-25 17:05 America/Chicago, from
`plans/handoffs/phase-03-slice-c-20260825-1652.md`. Slice C was split on the
handoff's own recommendation (its action 6) and with the user's agreement: C1 is
the AI-free deliverable planned here, and step 4b — the AI first cycle — becomes
its own slice with its own timebox.

## Why the split

The phase file gives 4b a separate 1.5-week timebox and a pre-agreed fallback,
so it was already a separable unit. Two further reasons decided it:

- The planner's input **is** the onboarding answers, and the plan-review screen's
  edit surface **is** the manual builder. Building 4b first means building
  against two contracts that do not exist yet.
- The live gateway probe (below) came back healthy, which removes the risk that
  justified pulling 4b forward. There is no longer a reason to front-load it.

## Gateway probe — handoff action 5, discharged

The handoff made this the blocking unknown: probe the live endpoint before
planning around it. Done, read-only, against the user's own self-hosted
OmniRouter. It is **live** — HTTP 200, 1,638 models, `x-omniroute-version
3.8.49`. The findings belong to 4b but are recorded here because they were paid
for here.

| Finding                                                                                                                                                                                                                                                                                                            | Consequence for 4b                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `response_format: {type: "json_schema", strict: true}` is **genuinely enforced**. Probed adversarially: a schema requiring `weekNumber: integer` and `colour: enum[red,blue]` against the prompt _"Reply with the plain sentence: Hello there. Do not output JSON"_ returned `{"weekNumber": 1, "colour": "red"}`. | `AI_ARCHITECTURE.md`'s structured-output strategy holds. The repair loop should rarely fire, but still must exist. |
| **`stream: false` must be sent explicitly.** Omitting `stream` returns SSE `data:` chunks, not a JSON body — a deviation from the OpenAI spec.                                                                                                                                                                     | A naive `res.json()` gateway breaks on the first call. Needs code and a doc note.                                  |
| Provider, resolved model, cost and latency arrive as **response headers** (`x-omniroute-model`, `-provider`, `-response-cost`, `-latency-ms`, `-request-id`), not in the body. Only `usage` is in the body.                                                                                                        | `ai_runs.resolved_model`/`provider`/`cost_metadata`/`latency_ms` all populate — from headers.                      |
| `usage.total_tokens` (289) ≠ `prompt_tokens + completion_tokens` (111).                                                                                                                                                                                                                                            | Never derive the total from the sum; persist what the gateway reports.                                             |
| `auto/*` aliases route **non-deterministically** — one alias resolved to three different models across four calls.                                                                                                                                                                                                 | Pin `AI_PLANNER_MODEL` to a concrete model, not an `auto/` alias, so `ai_runs` comparisons mean something.         |
| `AI_PLANNER_MODEL`, `AI_FAST_MODEL`, `AI_VIDEO_MODEL` are **unset** in `.env`; only the embedding role is configured.                                                                                                                                                                                              | 4b must choose and set one. Not a new env var — the key already exists in `src/server/env.ts` and `.env.example`.  |
| The existing `PlanDraftPayload.dayIndex` is **1-14**; `AI_SAFETY.md` gate 1 requires `day_offset` **0-13**, which is also what `workout_days` stores.                                                                                                                                                              | A real contract conflict to reconcile in 4b. C1 uses 0-13 throughout, matching the table.                          |

## Outcome

A signed-in user can complete onboarding, then build a fourteen-day training
cycle by hand and activate it, and can record a daily check-in that carries an
optional bodyweight — offline included. Five tables that have existed since
Slice A but were never written get their first writer.

## Constraints

- `docs/PRODUCT_SPEC.md` → `ARCHITECTURE`/`DATA_MODEL` → the phase file, in that
  order. `FRONTEND_DATA_ARCHITECTURE.md` §6 governs the form stack: RHF + Zod,
  one schema module shared with the Route Handler that re-validates it.
- §5 forbids TanStack Table on onboarding and planning surfaces. Custom UI, any
  viewport.
- Schema changes are additive only. One additive column here, argued below.
- Domain logic out of components. DB code server-only. A browser-bundled module
  imports neither `server-only` nor Drizzle.
- No new env variable. Verified: onboarding and the builder introduce no
  configuration.
- `generate` + `migrate`, never `drizzle-kit push`. `pg_dump` of the dev database
  before the migration runs.
- `pnpm verify` green throughout; `pnpm format` before every gate, because
  `format:check` runs first and fails on unformatted markdown anywhere.
- Every new guard proved by mutation, each mutation confirmed applied with
  `grep -cF` before its result is believed.

## Non-goals

Named so they are not drifted into:

- **All of 4b** — OmniRouterGateway, the PlanDraft Zod schema, `validate-plan`,
  the first-cycle prompt, the deterministic template, the review screen, the
  approval service. `src/server/ai/gateway/index.ts` keeps throwing on
  `ENABLE_AI=true` and that stays correct.
- `/today`'s workout card, the logger, timers, Wake Lock, history, finish and
  abandon, the offline cold start — all Slice D.
- Full preference tuning. The phase file says onboarding stays minimal.
- **The `(app)` route group and bottom navigation.** The phase file lists it, but
  three of its four destinations do not exist yet. Routes stay flat, matching
  the current tree, and the nav lands in Slice D when there is something to
  navigate between. Flagged rather than silently dropped.

## Acceptance criteria

Observable, each one a test:

1. `/onboarding` renders for a signed-in user. Submitting writes `user_profiles`
   (unit system, effort scale, available days, goal, experience, max workout
   minutes), the selected `user_equipment` rows, and zero or more
   `movement_restrictions` rows — in **one** transaction.
2. Re-submitting updates rather than duplicating: equipment is replaced as a
   set, and the profile row is updated, never inserted twice.
3. The onboarding Zod module is the same file client and server. A raw `PUT`
   carrying a payload the client would have rejected comes back 400, not 500 and
   not a partial write.
4. An un-onboarded user landing on `/today` is sent to `/onboarding`; an
   onboarded one is not.
5. `/plan/new` creates a cycle with day offsets **0-13** inclusive and
   `ends_on = starts_on + 13`.
6. The editor can mark a day rest, add `normal`/`superset`/`circuit` groups with
   a label and position, and add planned exercises carrying targets and
   `progression_strategy`.
7. Activating a cycle sets `status = 'active'`. A second activation for the same
   user is refused by the existing partial unique index and surfaces as a clean
   **409**, never a 500.
8. A check-in carrying `bodyweightKg` writes **both** `daily_checkins` and
   `bodyweight_entries` in the same transaction; a check-in without one writes
   only `daily_checkins`.
9. The check-in form submits through `src/lib/offline/` — offline it persists to
   Dexie and reports Pending; on reconnect the drain lands it on the server.
10. `pnpm verify` exit 0. Integration ≥ 243 + new. e2e ≥ 26 + new.

## The one additive column

`user_profiles` gets a row at registration (`src/server/auth/webauthn.ts:229`)
carrying only `timezone`, so "has this user onboarded" has no answer today, and
no document defines a marker. Two options:

| Option                                                               | Verdict                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Derive it: `primary_goal IS NOT NULL AND available_days IS NOT NULL` | **Rejected.** It conflates "the user answered the questions" with "these two columns happen to be populated right now". A later settings edit that clears a goal would silently push a long-standing user back through onboarding.            |
| Add `user_profiles.onboarded_at timestamptz` (nullable)              | **Chosen.** Explicit, additive, and it also records _when_ — which the dogfood data window wants. Slice A set the precedent for adding a column DATA_MODEL does not list when nothing else made a requirement implementable, and recorded it. |

One migration, additive, `pg_dump` first. `DATA_MODEL.md` gets the column.

## Steps

1. **Backup + migration.** `pg_dump` the dev database. Add `onboarded_at`,
   `generate` + `migrate`, apply to `cyclefit`, `cyclefit_test`, `cyclefit_e2e`.
   Confirm the reference catalog still reads 3,240 / 3,240 afterwards.
2. **Onboarding domain + server.** `src/lib/onboarding/profile.ts` (shared Zod,
   browser-safe); extend `src/server/repositories/profile.ts` with a
   read and a single-transaction save; `src/app/api/onboarding/route.ts` GET +
   PUT. Integration tests against real Postgres, following
   `tests/integration/workout-ops-route.test.ts`'s pattern of mocking only the
   auth guard.
3. **Onboarding UI.** `src/app/onboarding/page.tsx` + `src/features/onboarding/*`.
   One RHF form with sections rather than a wizard — the phase file says minimal,
   and a wizard is state machinery this slice does not need. Equipment as chips
   over the 39 seeded rows; restrictions as a small repeatable list. `/today`
   redirects when `onboarded_at` is null.
4. **Cycle domain + server.** `src/lib/cycles/plan-input.ts` (shared Zod for a
   whole cycle); extend `src/server/repositories/cycles.ts` with list/create/
   update/activate/delete-draft; `src/server/services/cycle-editor.ts` for the
   transactional save and the activation guard that maps the unique-index
   violation to 409; `src/app/api/cycles/*`. Integration tests.
5. **Builder UI.** `src/app/plan/{page,new/page,[cycleId]/page}.tsx` +
   `src/features/cycles/*` — fourteen day cards, rest toggle, groups, planned
   exercise rows with an exercise picker reusing `/api/exercises/search`, and
   target fields. Custom UI throughout.
6. **Check-in + the offline queue's first consumer.** Add optional
   `bodyweightKg` to `checkinPayload` in `src/lib/workouts/operations.ts`
   (additive, backward compatible); extend `upsertCheckin` to upsert
   `bodyweight_entries` by `(user, measured_on)` in the same transaction; build
   `src/features/today/checkin-form.tsx` enqueueing through `enqueueOperation`
   with `CHECKIN_QUEUE_GROUP`; mount the sync engine.
7. **Test sweep + mutation proofs.** Unit, dom, integration, e2e. Every new guard
   killed by a mutation, each confirmed applied with `grep -cF`.
8. **Review gate.** `tester` and `code-reviewer`, authorized by the user for this
   session, told to work directly rather than fan out. Working tree fingerprinted
   before and after.
9. **Finalize.** Docs impact, plan sync-back, commit, journal.

## Risks carried in

From the handoff, still live: the dynamic-route precache question (Slice D,
does not block C1); the table-wide reclaim's accepted double-send; a subagent
finding is a claim, not a fact; an unapplied mutation looks exactly like a
passing test; `scripts/backup.sh` is production-only and fails against dev.

Closed since the handoff was written: the 43 unpushed commits are now pushed —
`origin/main` is at `04dba59`.

New here: **step 5 is the largest single UI surface in the phase**, and it is the
same surface 4b's review screen will reuse. If it overruns, the cut is the group
editor — a cycle of plain ungrouped days is still a usable manual cycle, and
`exercise_groups` already has a schema — not the fourteen-day structure or
activation.
