---
title: "Phase 3 slice D6: UI finish pass"
description: "Equipment presets, a general settings screen, the bottom navigation, button check-in scales and readable labels — the last pre-dogfood slice of Phase 3."
status: completed
priority: P1
effort: "4-5d"
branch: main
tags: [frontend, ux, phase-3, pre-dogfood]
created: 2026-09-02
blockedBy: []
blocks: []
---

# Phase 3 slice D6: UI finish pass

## Overview

Executes the accepted design in
`plans/reports/plan-260829-1808-ui-ux-finish-pass.md` §4–§6 (slice A only).
Every item is polish on screens Phase 3 already built plus the bottom
navigation Phase 3 scoped and deferred
(`plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md`
line 133, deferral at line 739). No new product capability, no new snapshot key,
no schema change beyond a data-only backfill of an existing nullable column.

Verified against the tree on 2026-09-02 (HEAD `e343031`, all suites green):

- `equipment.category` exists, is `text` nullable, and is NULL on all 39 rows.
- `FivePointScaleField` is still a `<select>` (`src/features/forms/five-point-scale.tsx`);
  the buttons decision (§5) is NOT yet implemented. Used by
  `today/checkin-form.tsx` (3 scales) and `workouts/finish-workout.tsx` (2).
- Onboarding renders `trainingExperience` and `noveltyPreference` as raw enum
  values (`onboarding-form.tsx` lines 208, 308) and promises "You can change
  any of it later"; the only settings route is `/settings/security`.
- Today's header carries ad-hoc History / Library / Settings links with the
  comment "D6 owns the nav" (`today-screen.tsx` lines 117–138).
- The Today unsynced-count badge already exists
  (`src/features/today/today-sync-badge.tsx`) — not part of this slice.
- `/today` and `/workout` are `force-static` precached shells; `/plan`,
  `/library`, `/history`, `/settings/*`, `/onboarding` are `force-dynamic`.
- The logger reads unit, effort scale, rest default and Wake Lock from the
  snapshot's `preferences` key (`workout-screen.tsx` 104, 262, 323), which the
  server assembles from `user_profiles`.

## Decisions (user, 2026-09-02, plus carried from 2026-08-29)

1. **The general settings screen ships in this slice.** It owns `unit_system`,
   `effort_scale`, `rest_timer_default_seconds`, `wake_lock_enabled` and the
   equipment set together, as the Phase 3 file already prescribes (lines
   482–490), and mirrors the snapshot bound on rest seconds (positive, ≤ 3600).
2. **Equipment categories** — accepted draft, stored in `equipment.category`:
   - `commercial-gym` (14): barbell, dumbbell, kettlebell, ez-bar, trap-bar,
     weight-plate, cable, landmine, bench-flat, bench-incline, bench-decline,
     pull-up-bar, plyo-box, medicine-ball
   - `home-basic` (9): resistance-band, miniband, superband,
     suspension-trainer, ab-wheel, sliders, stability-ball, parallette-bars,
     gymnastic-rings
   - `specialty` (15): sled, tire, sledge-hammer, battle-ropes, climbing-rope,
     slam-ball, wall-ball, sandbag, heavy-sandbag, bulgarian-bag, macebell,
     indian-club, clubbell, gravity-boots, slant-board
   - `bodyweight` (1): bodyweight — its own bucket, because the user's rule is
     "bodyweight belongs to both presets" and one column holds one value.
     Presets are unions of buckets defined in code, so both the Commercial gym
     and the Home preset include it without a hard-coded slug exception.
     14 + 9 + 15 + 1 = 39.
3. **Presets replace the selection and read as a reset** ("Start from commercial
   gym"), then reveal the selected buckets as checked chips for trimming;
   "Add more equipment" reveals the rest. "Everything" is the same interaction
   over all buckets. Never default everything on (design §4).
4. **Check-in control: five buttons per scale, no default, own polarity per
   scale, end labels** (design §5 build contract). Tapping the selected button
   again clears it so "unanswered" stays reachable after answering.
5. **Bottom navigation has four tabs**: Today, Plan, Library, History.
   `/inspiration` stays out until Phase 6. Settings is reached from Today's
   header, as PRODUCT_SPEC §13 says "settings separate".
6. **The nav renders on every `(app)` route including `/workout`.** The logger
   has no fixed-bottom UI (only a sticky-top timer bar), so a bottom bar costs
   padding, not a redesign. Revisit after the first phone session if it
   attracts accidental taps mid-set.

## Non-goals

- Library filtering by owned equipment (design Tier A) — not in §6 slice A.
- Themes, icon set, animated demos (design slice B, post-MVP).
- AI first cycle, rescheduling, TrueNAS deploy, device smoke, dogfooding.
- Offline editing of settings. Settings is an online, DB-authoritative screen
  like `/settings/security`; the logger picks up changes through the snapshot.
- Any new snapshot key or operation kind.

## Constraints

- **Back up the dev database before applying the data migration**
  (`docs/BACKUP_RESTORE.md`). Test and e2e databases are rebuilt by the suites.
- `/today` and `/workout` must stay `force-static`: the `(app)` layout may not
  read per-request user data. Guards stay in pages.
- Existing e2e test ids stay valid or the spec is updated in the same phase:
  `pick-equipment-<slug>`, `experience-select`, `unit-system-select`,
  `effort-scale-select`, `checkin-energy`, `history-link`, `library-link`.
- `setValueAs: nullableNumber` semantics are preserved: an unanswered scale
  reaches the payload absent, never 0 or null-as-value.
- `pnpm verify` green after every phase; `pnpm verify` before any
  `pnpm test:e2e` (the standalone server serves a stale artifact otherwise).
- Stage explicit paths. Conventional commits, one per phase.

## Phases

| #   | Phase                                                                                    | Status    | Depends on |
| --- | ---------------------------------------------------------------------------------------- | --------- | ---------- |
| 1   | [Equipment categories and presets](./phase-01-start.md)                                  | Completed | —          |
| 2   | [Settings screen](./phase-02-settings-screen.md)                                         | Completed | 1          |
| 3   | [Bottom navigation](./phase-03-bottom-navigation.md)                                     | Completed | —          |
| 4   | [Check-in scales and readable labels](./phase-04-check-in-scales-and-readable-labels.md) | Completed | 2          |

Phases 1, 3 and 4's control work are independent; 4 is sequenced last because
its label sweep and the parent-plan sync-back must see the finished slice.

## Success Criteria

- [x] Onboarding offers "Commercial gym", "Home / minimal" and "Everything";
      choosing one checks that preset's equipment and shows it for unchecking;
      "Add more equipment" reveals the remaining buckets. All 39 dev rows carry
      a category.
- [x] `/settings` edits units, effort scale, rest default, Wake Lock default and
      equipment; a saved change is what the logger renders on its next snapshot
      read; rest seconds outside 1–3600 are refused server-side.
- [x] Onboarding copy names Settings as where answers change later.
- [x] A four-tab bottom bar (Today, Plan, Library, History) is present on every
      app screen with the current tab marked; `/today` and `/workout` still
      serve from precache offline (existing PWA e2e).
- [x] Energy, soreness and sleep are answered with one tap on a five-button row
      with end labels and per-scale colour direction; an unanswered scale is
      still absent from the payload; the DOM and e2e tests drive the buttons.
- [x] No raw enum value (`beginner`, `balanced`, …) is rendered anywhere a user
      reads it.
- [x] `pnpm verify`, `pnpm test:integration`, `pnpm test:e2e` all green.
- [x] Phase 3 parent file: revision-log entry for D6, success criteria
      re-marked; whole-app `plan.md` Phase 3 row updated.

## Docs impact

- `docs/DATA_MODEL.md` line 76: `equipment.category` is now curated; list the
  four buckets.
- `docs/PRODUCT_SPEC.md` §13 is unchanged (Inspiration tab arrives with Phase 6).
- No change to `OFFLINE_SYNC.md`, `PWA.md`, `FRONTEND_DATA_ARCHITECTURE.md`.

## Risks

See each phase. The two that span phases: (a) moving pages into the `(app)`
route group touches many files at once — do it in one commit with no logic
change; (b) test ids drive three e2e specs — update spec and control together.

## Validation Log

### Session 1 — 2026-09-02

**Trigger:** user chose "Validate the plan" at the post-plan handoff.
**Questions asked:** 7 (plus 1 verification-failure confirmation)

#### Verification Results

- Claims checked: 34
- Verified: 31 | Failed: 2 | Unverified: 1 (resolved: route table prints ○/ƒ)
- Tier: Standard (Fact Checker + Contract Verifier)
- Failures:
  - `phase-01-start.md` step 5 claimed `e2e/planning.spec.ts` picks equipment
    chips; the picks are in `tests/dom/onboarding-form.test.tsx:151,257` and
    `tests/dom/custom-exercise-form.test.tsx:129`. Corrected.
  - `phase-04` claimed 8 `selectOptions` in `tests/dom/checkin-form.test.tsx`;
    there are 6 (plus 2 in `finish-workout.test.tsx:239-240`). Corrected.

#### Questions & Answers

1. **[Verification]** Correct Phase 1 step 5 to target the onboarding DOM test
   and leave the e2e onboarding flow untouched?
   - Options: Yes, correct it | Keep as written
   - **Answer:** Yes, correct it
   - **Rationale:** the step named the wrong file; the fix changes which test
     gains a preset press.
2. **[Architecture]** How should the equipment categories reach the database?
   - Options: SQL data migration 0010 | One-off backfill script | Code-only mapping
   - **Answer:** SQL data migration 0010
   - **Rationale:** journaled, reviewable, runs on TrueNAS via `db:migrate`.
3. **[Architecture]** Bodyweight in both presets with a single-value column?
   - Options: Own one-row bucket | Always selected, cannot be unchecked |
     Commercial gym only
   - **Answer:** Own one-row bucket
   - **Rationale:** presets stay unions of buckets; no slug special case; an
     empty equipment list keeps its meaning.
4. **[Scope]** Bottom navigation on `/workout` during an active session?
   - Options: Show it | Hide it on /workout
   - **Answer:** Show it
   - **Rationale:** consistent chrome; revisit after the first phone session.
5. **[Architecture]** Control for experience level and variety?
   - Options: Radio cards, label + description each | Keep the select, labelled
   - **Answer:** Radio cards
   - **Rationale:** all explanations visible; two e2e lines switch to click.
6. **[Tradeoffs]** Clearing a five-point answer?
   - Options: Tap the selected button again | Separate Skip button
   - **Answer:** Tap the selected button again
   - **Rationale:** no sixth target; `null` stays reachable; DOM test asserts it.
7. **[Scope]** Settings screen includes equipment?
   - Options: Include equipment | Preferences only
   - **Answer:** Include equipment
   - **Rationale:** keeps onboarding's "change it later" promise whole; reuses
     the Phase 1 picker through one shared write path.

#### Confirmed Decisions

- Data path: migration `0010_categorise-equipment.sql` — as planned.
- Bodyweight: own bucket, presets are bucket unions — as planned.
- Nav on `/workout`: shown — as planned (plan.md decision 6).
- Enum control: choice cards (`ChoiceField`) — as planned, but rendered as
  `aria-pressed` toggle buttons rather than ARIA radios after review: the
  controls have no arrow-key navigation and the scale clears on re-tap, which a
  radio must not do.
- Clear answer: re-tap — as planned.
- Settings includes equipment — as planned.

#### Action Items

- [x] Phase 1 step 5, success criterion and risk: DOM test, not e2e.
- [x] Phase 4 test counts: 6 + 2.

#### Impact on Phases

- Phase 1: step 5, one success criterion, one risk reworded. No scope change.
- Phase 4: a count. No scope change.
- Phases 2, 3: none.

### Whole-Plan Consistency Sweep

- Files reread: plan.md, phase-01-start.md, phase-02-settings-screen.md,
  phase-03-bottom-navigation.md, phase-04-check-in-scales-and-readable-labels.md
- Decision deltas checked: 2 (equipment picks → DOM tests; selectOptions count)
- Reconciled stale references: 3 (phase-01 step, criterion, risk) + 1 (phase-04)
- Unresolved contradictions: 0

## Unresolved questions

None.
