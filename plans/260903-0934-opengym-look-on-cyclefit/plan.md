---
title: "openGym look on CycleFit"
description: "Rebuild CycleFit's Next.js frontend in openGym's design language by copying its tokens, icons, controls and sheets under AGPL, port openGym's progression module as the deterministic engine, and keep every server, offline and AI layer as it is."
status: completed
priority: P1
effort: "21d"
branch: main
tags: [frontend, design-system, agpl, progression, pre-dogfood]
created: 2026-09-03
blockedBy: []
blocks: []
---

# openGym look on CycleFit

## Overview

**Progress (2026-09-05): 7 of 7 phases done — plan complete** — Phase 1
(licence/docs, `8fe34d2`), Phase 2 (design foundation, `3b7f2c3`), Phase 3
(Today/Workout/Plan screens, `4bf4b03`+`38dd708`+`831b61c`), Phase 4
(progression engine port and workout prefill, `b0d8d53`+`a8769ae`), Phase 5
(Library, Settings, Login and onboarding,
`eb86e8b`+`5928dee`+`2e4d22d`+`25140a8`), Phase 6 (Stats: heatmap, muscle map,
e1RM, history, `a242d75`+`6dd765d`+`dbbbe06`), Phase 7 (exercise media:
match, fetch, serve, display, `4222fb9`+`0090aeb`+`f5c7c6c`). Pushed to
`origin/main` at `f5c7c6c` on 2026-09-05.

Executes the accepted brainstorm
`plans/reports/brainstorm-260903-0928-opengym-look-on-cyclefit.md`. The user
wants openGym's UI and UX on the phone and CycleFit's backend behind it.
Decisions (2026-09-03): copy openGym's design assets under AGPL; sequence
foundation → gym screens → AI-first-cycle UI → engine → remaining screens;
port openGym's progression module instead of writing the whole-app Phase 4
engine from scratch. This supersedes `docs/PRODUCT_SPEC.md` §4 and the verdict
of `plans/reports/2026-08-24-build-vs-opengym-decision.md`. No fork.

Verified against the tree at HEAD `f5c7c6c` and the openGym mirror
`arvids-unavailable/openGym` (last push 2026-08-03; upstream no longer
resolves) on 2026-09-03:

- CycleFit theme: `src/app/globals.css` is Tailwind v4 CSS-first with eight
  `@theme` colour tokens (`--color-surface`, `-surface-raised`,
  `-border-subtle`, `-ink`, `-ink-muted`, `-accent`, `-accent-ink`,
  `-danger`) plus five scale colours; dark only (`color-scheme: dark`).
  Components reference them as `bg-[var(--color-surface)]`.
- CycleFit shell: `src/app/(app)/layout.tsx` renders children plus
  `BottomNav` (four text tabs: Today, Plan, Library, History; test ids
  `nav-today`, `nav-plan`, `library-link`, `history-link`, `bottom-nav`).
  The layout must not read cookies or headers: `/today` and `/workout` are
  `force-static` precached shells (`docs/PWA.md`).
- CycleFit has no sheet, toast, icon, segmented, switch or stepper primitive.
  Forms use `src/features/forms/fields.tsx` (option buttons emit
  `pick-<field>-<value>` test ids) and `five-point-scale.tsx`.
  `src/components/` is empty. Feature code totals 7,878 lines across
  `src/features/**`; the largest screens are `set-row.tsx` (605),
  `workout-screen.tsx` (394), `onboarding-form.tsx` (388), `day-card.tsx`
  (388), `exercise-card.tsx` (354), `cycle-editor.tsx` (309).
- `user_profiles` has `unit_system`, `effort_scale`, `wake_lock_enabled`,
  `rest_timer_default_seconds`; no theme or accent column.
- openGym tokens (`frontend/src/index.css` lines 20-113): dark-default
  surfaces `--bg/--bg-el/--surface/--surface-2/--surface-3`, labels
  `--label..--label-4`, separators, the iOS system palette, accent
  `--acc/--acc-2/--on-acc/--acc-soft/--acc-line` switched by
  `:root[data-accent=…]` (lime, sky, orange, violet, pink, red, teal, gold)
  and `:root[data-theme="light"]`, radii `--r-sm/--r/--r-lg/--r-xl/--r-card`,
  `--pad`, `--icon-stroke`, motion `--ease/--fast/--med`, safe areas. 118
  component classes in 45 KB; font stack is the system stack. Contrast of
  `--on-acc` per accent is measured, not guessed (comment at line 95).
- openGym primitives: `components/Icon.jsx` (12 KB, ~80 stroke icons via
  `ICON_NAMES`), `components/ui.jsx` (NumberField, TextField, TextArea,
  SearchField, Switch, Segmented, Stepper, Slider, Check, Section, Row,
  SelectRow, Button; `bindUI` lets controls open sheets), `store/useUI.js`
  (sheet stack `{ id, render, kind: 'sheet' | 'center', locked }`, toast,
  rest timer, work timer), `components/{TabBar,RestTimer,Toast,Modals,
Heatmap,BodyMap,LineChart,Media,Stepper,NumField,ErrorBoundary}.jsx`,
  `sheets.jsx` (60 KB of flows: bwSheet, exercisePicker, exConfigSheet,
  glyphPicker, workoutCompleteSheet, calendarSheet, …), `lib/glyphs.js`
  (routine glyph groups), `lib/body-paths.js` (94 KB, MIT-derived MuscleMap).
- openGym tab bar: Home, Plan, centre Start/Resume button (starts today's
  routine or resumes the active workout), Stats, Exercises. Views: Home 8 KB,
  Plan 2.7 KB, RoutineEdit 6.6 KB, Workout 19 KB, Stats 17 KB, History 0.9 KB
  (lives under Stats), Library 3.6 KB, Settings 21.6 KB (8 Sections, 30 Rows),
  Login 5 KB, Admin 10 KB.
- openGym training logic: `lib/progression.js` (12.9 KB; `POLICIES` off,
  linear, greyskull, double, time; `readSession`, `sessionsFor`,
  `stallCount`, `nextPrescription` → `{ policy, kind: first|up|hold|deload|off,
weight?, reps?, sets?, sec?, why: [template, ...args] }`, `applyPrescription`;
  bodyweight rep ceiling with `MAX_BW_SETS`; `DELOAD_AFTER`, 10 % deload
  snapped to the increment) with `progression.test.js` 18.7 KB;
  `lib/history.js` (`modeOf`, `isBw`, `isPerSide`, `repStep`, `buildSets`,
  `supersetUnits`, `streakWeeks`), `lib/onerm.js` (Epley default, `REP_CAP`
  12, `bestSetOf`, `e1rmSeries`, `is1RMRecord`), `lib/effort.js` (RIR/RPE
  conversion, `effortSummary`, histogram).
- openGym PWA: runtime-caching service worker, media cache-first, API never
  cached; manifest `display: standalone`, `orientation: portrait`. CycleFit
  keeps Serwist and its precache model; nothing from `sw.js` is copied.
- Whole-app plan Phase 4 ("Deterministic Engine and Cycle Review", 2w,
  pending) still expects a from-scratch engine; `docs/PROGRESSION_ENGINE.md`
  describes a `ProgressionStrategy` interface in `src/domain/progression/`
  that does not exist yet (`src/domain/` is absent).

## Decisions

1. **Copy, do not imitate.** Tokens, icon paths, control markup and sheet
   behaviour come from openGym source with an origin header in every copied
   file. The repository becomes AGPL-3.0 (Phase 1). No shadcn or Radix
   (validation V1): the primitives are openGym's own controls ported to
   TypeScript, and sheet accessibility (focus trap, Escape, `aria-modal`) is
   written in the sheet renderer.
2. **Two-layer CSS.** openGym's custom properties are copied verbatim into
   `globals.css`; Tailwind's `@theme` tokens are re-pointed at them
   (`--color-surface: var(--bg)`, `--color-surface-raised: var(--surface)`,
   `--color-border-subtle: var(--sep)`, `--color-ink: var(--label)`,
   `--color-ink-muted: var(--label-2)`, `--color-accent: var(--acc)`,
   `--color-accent-ink: var(--on-acc)`, `--color-danger: var(--red)`). Every
   existing screen recolours in Phase 2 before any screen is rebuilt.
   Component classes that openGym defines (`.card`, `.seg`, `.sheet`, `.row`,
   `#tabbar`, …) are copied as a plain CSS layer and used by the ported
   primitives; Tailwind utilities remain for layout.
3. **Theme and accent live on the profile** (`user_profiles.theme`
   `dark|light`, `accent` one of openGym's eight, default `dark`/`lime`),
   synced like openGym does, mirrored to `localStorage` and applied by an
   inline pre-paint script on `<html data-theme data-accent>` so the static
   `/today` and `/workout` shells never flash. One migration, backed up
   first.
4. **Five-slot tab bar** replaces the four-tab bar: Today, Plan, centre Start
   / Resume (to `/workout`), Stats, Library. `/history` becomes a screen
   reached from Stats (openGym does the same). Test ids `nav-today`,
   `nav-plan`, `library-link` stay on the bar; `history-link` leaves the bar
   (no e2e spec clicks it; the one DOM test changes to `nav-stats`). Until
   Phase 6 exists the Stats tab routes to `/history` (validation V4).
5. **Sheets replace inline modals.** A sheet stack (`kind: sheet | center`,
   lock, close-on-backdrop) in `src/features/ui/` backed by a tiny external
   store (no Zustand; `useSyncExternalStore`). Existing pickers
   (`exercise-picker`, `substitute-picker`, `finish-workout`, `checkin-form`)
   move into sheets in Phase 3. Input flows are sheets; detail pages
   (`/history/[sessionId]`, `/library/[id]`) stay routes (validation V3).
6. **Screens are rebuilt, not restyled**, in openGym's structure and copy,
   against CycleFit's queries and mutations. Test ids that the e2e suite
   depends on are preserved or changed with the spec in the same commit.
   CycleFit-only screens (cycle editor, cycle review, AI draft banner,
   Inspiration) use the same primitives and layout grammar.
7. **Progression is a port, not a rewrite.** `progression.js`, the
   session-reading half of `history.js`, `onerm.js` and `effort.js` become
   TypeScript under `src/domain/progression/` with openGym's tests translated
   one-for-one. CycleFit's persisted sets feed the port through one adapter.
   `nextPrescription` prefills the workout screen and its `why` renders under
   every target; the cycle-review metrics of whole-app Phase 4 consume the
   same functions later. Strategy keys (verified at HEAD, no migration
   needed): `manual → off`, `linear → linear`, `amrap_based → greyskull`,
   `double_progression → double`, `time_progression → time`,
   `bodyweight_progression` and `repetition_progression → double` with the
   bodyweight and no-increment branches; the mapping is a tested table in
   `src/domain/progression/strategy-map.ts`. Prescriptions reach the phone
   inside the workout snapshot as one new versioned `prescription` field per
   planned exercise, computed by the snapshot writer (validation V2); the
   snapshot's single `previousPerformance` session is not enough history for
   stall counting, so the result ships, not the inputs.
8. **Exercise media comes from openGym's dataset, fetched by the operator.**
   (validation V5, replaces "KB URLs only") Phase 7 matches knowledge-base
   exercises to `hasaneyldrm/exercises-dataset` and fetches the 180×180 GIF
   and JPEG for each match into `MEDIA_STORAGE_PATH`, exactly as openGym's
   `fetch-media.sh` does on first run. The media is © Gym visual under its
   own terms, so it is never committed, never baked into an image, always
   attributed, and recorded as personal use in `docs/DATA_SOURCES.md`.
9. **Timebox.** Dogfood gate 2026-10-15 stands. Phases 1-3 protect it;
   pre-decided cut if Phase 3 finishes after 2026-09-26: Phase 6 ships the
   heatmap only (no muscle map, no 1RM curve) and Phase 5's Login/onboarding
   receive tokens and primitives but not a layout rebuild.
10. **Relation to other plans.** The AI first cycle plan
    (`plans/260902-1955-phase-03-slice-4b-ai-first-cycle/`) keeps its Phases
    1-2 independent; its Phase 4 (UI) waits for this plan's Phase 2 and builds
    its banner and editor changes in the new look. Whole-app Phase 4's engine
    scope is fulfilled by this plan's Phase 4; its cycle-review scope remains
    there. Both plans get a sync-back note in this plan's Phase 1.

## Non-goals

- Forking openGym, running its server, Zustand, React Router, Vite, Capacitor.
- i18n, importers, admin dashboard, push notifications, plan sharing/PDF,
  body-weight goal tracking beyond the existing check-in, guest/demo mode.
- Pixel parity on CycleFit-only screens; the 14-day cycle model stays.
- Copying openGym's service worker, exercise dataset or media.
- Any change to AI safety, the 4b backend design, offline sync semantics.

## Constraints

- Every copied file starts with a header naming the openGym path and commit
  (`arvids-unavailable/openGym@<sha>`), the AGPL-3.0 licence and the year.
  `LICENSE` is AGPL-3.0; `NOTICE.md` credits openGym and MuscleMap.
- `/today` and `/workout` remain `force-static`; the `(app)` layout reads no
  request data; theme is applied client-side.
- Offline cold-start e2e (`e2e/offline-workout.spec.ts`, `e2e/pwa.spec.ts`)
  green after every phase; no new snapshot key except Phase 4's versioned
  `prescription` field (with a snapshot migration test); no change to
  operation kinds.
- Touch targets ≥ 44 px; reduced-motion honoured (openGym's rule copied).
- `pnpm verify` green after every phase, `pnpm verify` before any
  `pnpm test:e2e`, the integration project never from two processes.
- Database changes (Phase 2 theme/accent migration, Phase 7 media data
  load) follow `docs/BACKUP_RESTORE.md`: backup first, then change. Phase 4
  needs no migration (strategy enum verified complete).
- Conventional commits, one per phase (docs sync-back may be a second), no
  AI references, no plan ids or phase numbers in code, tests or messages.
  Stage explicit paths. Subagents only with the user's approval.

## Phases

| #   | Phase                                                                                        | Status | Depends on |
| --- | -------------------------------------------------------------------------------------------- | ------ | ---------- |
| 1   | [Licence, inventory and design-system doc](./phase-01-start.md)                              | Done   | —          |
| 2   | [Design foundation: tokens, icons, primitives, sheets, tab bar](./phase-02-foundation.md)    | Done   | 1          |
| 3   | [Gym screens: Today, Workout, Plan](./phase-03-gym-screens.md)                               | Done   | 2          |
| 4   | [Progression engine port and workout prefill](./phase-04-progression-port.md)                | Done   | 3          |
| 5   | [Library, Settings, Login and onboarding](./phase-05-remaining-screens.md)                   | Done   | 2          |
| 6   | [Stats: heatmap, muscle map, 1RM, history](./phase-06-stats.md)                              | Done   | 4, 5       |
| 7   | [Exercise media: openGym's GIF pipeline for matched exercises](./phase-07-exercise-media.md) | Done   | 3, 5       |

**Plan complete: all 7 phases done.** Phase 4 finished on 2026-09-05:
`src/domain/` now exists (`policies.ts`, `next-prescription.ts`, `one-rm.ts`,
`effort.ts`, `strategy-map.ts`, `from-cyclefit.ts`). Phase 3 finished on
2026-09-03, before the 2026-09-26 timebox cut in decision 9, so the cut is
not triggered. Phase 5 finished on 2026-09-05: Library, Settings, Security,
Login, Register and onboarding are all rebuilt (not tokens-only — the
timebox cut did not fire for Login/Register or onboarding either);
`fields.tsx` is gone. Phase 6 finished on 2026-09-05: full scope shipped
(heatmap, body map, e1RM chart, history), the timebox cut did not fire
(Phases 4 and 5 both finished on 2026-09-05, so Phase 6 started with no cut
trigger active); `pnpm verify` green, integration 25 files / 438 tests,
`pnpm test:e2e` 30/30. Phase 7 finished on 2026-09-05: match → fetch → serve
→ display pipeline shipped, but the real match count (45 of 3,240) is far
below this file's prediction (order of 1,000) — see
`phase-07-exercise-media.md`'s Deviations and the fired "Match quality" risk;
`pnpm verify` green, integration 444/26 files, `pnpm test:e2e` 31/31.

One item from an earlier phase is still open, not closed by Phase 7: Phase
5's 22 screenshots have no side-by-side comparison note against openGym's
demo (unlike Phase 3's `comparison.md`) — see Unresolved questions below.

Cook order: 1, 2, 3, then the AI first cycle plan's Phase 4, then 4 (done),
5 (done), 6 (done), 7 (done). Nothing left to cook in this plan.

## Success Criteria

- [x] `LICENSE` AGPL-3.0, `NOTICE.md`, README derivation statement, spec §4
      rewritten; every copied file carries its origin header (grep test).
      Met in Phase 1 (`8fe34d2`): `LICENSE` is the AGPL-3.0 text,
      `package.json` `license: "AGPL-3.0-or-later"`, `NOTICE.md` exists,
      `README.md` states the derivation, `docs/DESIGN_SYSTEM.md` and
      `tests/unit/derived-file-headers.test.ts` exist (verified by reading
      the files).
- [x] Both themes and all eight accents switch from Settings, persist on the
      profile, survive reload without a flash on `/today` (DOM test for the
      pre-paint script; e2e toggles theme and reloads).
      Met in Phase 2 (`3b7f2c3`): `src/features/settings/appearance-section.tsx`
      exists; `phase-02-foundation.md` success criteria confirm
      `tests/dom/theme.test.tsx` and `tests/integration/preferences-route.test.ts`
      pass and `/today`/`/workout` stay static.
- [x] Phone-width screenshots of Today, Workout (idle, active set, rest
      running, complete), Plan, Library, Settings, Login next to the openGym
      demo in `plans/260903-0934-opengym-look-on-cyclefit/reports/`; layout,
      spacing, radii, type sizes and colours match by inspection.
      Met: 23 both-theme screenshots of Today, Workout and Plan sit in
      `reports/screens-phase-03/` with a class-by-class comparison note
      (Phase 3); 22 both-theme screenshots of Library, Settings, Security,
      Login, Register and onboarding sit in `reports/screens-phase-05/`
      (Phase 5). Phase 5's set has no side-by-side comparison note like
      Phase 3's `comparison.md` — see this plan's Unresolved questions.
- [x] Five-slot tab bar with icons; centre button starts today's workout or
      resumes the active one; rest timer bar sits above it while resting.
      Met in Phase 2 (`3b7f2c3`): `bottom-nav.tsx` has `nav-today`, `nav-plan`,
      `nav-start` (dumbbell/play icon), `nav-stats`, `library-link`;
      `rest-timer.tsx` restyled as the fixed bar above it.
- [x] Progression port: every case of openGym's `progression.test.js`,
      `onerm.test.js` and the effort tests passes in TypeScript; the workout
      screen prefills targets from `nextPrescription` and shows `why`.
      Met in Phase 4 (`b0d8d53`+`a8769ae`): `src/domain/progression/`
      exists with the ported policies, one-rm, effort, strategy-map,
      from-cyclefit modules and translated tests; `set-entry.ts` prefills
      from the prescription and `exercise-card.tsx` shows the kind chip and
      why sheet.
- [x] Stats: activity heatmap, muscle map (front/back, week/month/all,
      untrained list), per-exercise e1RM curve, history list reachable from
      Stats.
      Met in Phase 6 (2026-09-05):
      `src/app/(app)/stats/page.tsx` with Overview (heatmap,
      summary tiles), Body (MuscleMap figure, ranked regions, "not trained"
      chips, region sheet, 7/14/28-day ranges), Exercises (picker + e1RM line
      chart with PR markers), History (moved from `/history`, ids kept);
      server aggregates in `src/server/stats/` reuse
      `src/domain/progression/one-rm.ts`. 12 both-theme screenshots in
      `reports/screens-phase-06/`.
- [x] Media: matched exercises show the dataset animation in Library,
      detail and Workout with the Gym visual attribution; no media file in
      git or in the image.
      Met in Phase 7 (2026-09-05): `src/components/media.tsx` wired into the
      Library list, `/library/[slug]` detail route and the Workout exercise
      card; 45 of 3,240 catalog exercises matched (far below this file's
      "order of 1,000" prediction — see `phase-07-exercise-media.md`'s
      Deviations); attribution shown from `exercise_media.attribution`; media
      volume covered by the pre-existing `.gitignore`/`.dockerignore` `/data/`
      pattern, nothing committed or baked into the image.
- [x] `pnpm verify`, `pnpm test:integration`, `pnpm test:e2e` green after
      every phase; offline cold-start journey unchanged.
      Met: true through Phase 6 (`pnpm verify` green; integration 25 files /
      438 tests incl. `stats-repository.test.ts` and `stats-routes.test.ts`;
      `pnpm test:e2e` 30/30) and Phase 7 (`pnpm verify` green with SW
      precaching 45 URLs / 1.67 MB; integration 444 tests / 26 files;
      `pnpm test:e2e` 31/31, offline cold-start specs included, unchanged).
- [x] The AI first cycle plan's Phase 4 file lists this plan's Phase 2 as a
      dependency; whole-app plan Phase 4 row and `docs/PROGRESSION_ENGINE.md`
      point at the port.
      Met: the AI first cycle plan's `plan.md` (line 143-147) and whole-app
      plan's `plan.md` (line 44) already reference this plan's Phase 2/4;
      `docs/PROGRESSION_ENGINE.md` was rewritten in Phase 4 around the ported
      engine (policy table, stall/deload rules, strategy mapping, adapter,
      where the prescription is computed and cached).

## Docs impact

- `README.md`: stack line, licence badge, derivation paragraph.
- `docs/PRODUCT_SPEC.md` §4: replace the "never copy" boundary with the AGPL
  derivation rule and the copy-with-header convention.
- New `docs/DESIGN_SYSTEM.md` (Phase 1): token map, primitives inventory,
  sheet API, icon names, screen grammar, what is copied from where.
- `docs/PROGRESSION_ENGINE.md` (Phase 4): describes the ported policies and
  the adapter; `docs/ARCHITECTURE.md` `src/domain/` line becomes true.
- `docs/DATA_MODEL.md`: `user_profiles.theme/accent`, any strategy key.
- `docs/PWA.md`: pre-paint theme script and why the shells stay static;
  Phase 7's `/media/` runtime cache entry.
- `docs/DATA_SOURCES.md`, `docs/EXERCISE_IMPORT.md`,
  `docs/TRUENAS_DEPLOYMENT.md`, `NOTICE.md` (Phase 7): dataset provenance,
  media terms, fetch command, volume sizing.

## Risks

- **Tailwind token aliasing breaks a utility.** `@theme` values that are
  `var()` references cannot be used with opacity modifiers (`bg-accent/20`).
  Signal: `pnpm verify` or a visual diff. Response: grep for `/[0-9]+` on
  colour utilities in Phase 2 and replace with `--acc-soft`/`--acc-line`.
- **Theme flash on static shells.** Signal: light users see a dark frame on
  cold start. Response: the inline script reads `localStorage` before paint;
  DOM test asserts the attribute is set before hydration.
- **Sheet stack vs Next.js routing.** Back-button behaviour differs from
  openGym's hash router. Response: sheets are not routes; the Android back
  gesture closes the top sheet via `popstate` guard only if a later phase
  needs it (not in scope).
- **Progression semantics differ from CycleFit's data.** openGym reads
  `sets[].done`, `r`, `w`, `sec`; CycleFit stores logged sets with
  `completed_at`, reps, load, duration, RIR/RPE. Response: one adapter with
  fixture tests built from real integration rows; policies untouched.
- **Timebox.** Recorded in decision 9 with the pre-decided cut.
- **Mirror disappears.** The openGym repo we copy from is a mirror of a
  vanished upstream. Response: Phase 1 records the commit SHA and vendors
  nothing beyond what is copied into `src/`.

## Unresolved questions

1. Gym visual's terms for the exercise media are not an open licence. Phase 7
   copies openGym's posture (operator fetches, nothing redistributed,
   attribution kept, personal use). If CycleFit is ever published or hosted
   for others, the media must be licensed from Gym visual or stripped first.
2. Phase 5's 22 screenshots have no side-by-side comparison note against
   openGym's demo, unlike Phase 3's `comparison.md`. Decide whether one is
   still wanted before closing the plan-level screenshot criterion for good,
   or accept the shots alone as sufficient evidence.

## Validation Log

### Session 1 — 2026-09-03

**Trigger:** post-plan handoff, user chose "Validate the plan".
**Questions asked:** 6

#### Verification Results

- **Tier:** Full (7 phases)
- **Claims checked:** 52
- **Verified:** 41 | **Failed:** 9 | **Unverified:** 2

##### Failures (all corrected in the files, none auto-applied without the

interview where a decision was involved)

1. [Fact Checker] `logged_sets` (Phases 4, 6) — table is `set_logs` under
   `exercise_logs` (`src/server/db/schema/workouts.ts:353-397`).
2. [Fact Checker] `/api/profile` (Phase 2) — actual route
   `src/app/api/settings/preferences/route.ts`, schema
   `src/lib/settings/preferences.ts:29`, repository
   `src/server/repositories/profile.ts`.
3. [Fact Checker] `drizzle/0012_…` (Phase 2) — last migration is `0010`, so
   the next is `0011`.
4. [Fact Checker] `LICENSE` listed as Modify (Phase 1) — file does not exist;
   `package.json` has no `license` field. Both are creates.
5. [Contract Verifier] "e2e specs that click `history-link`" (Phase 2) — zero
   e2e callers; one DOM assertion (`tests/dom/bottom-nav.test.tsx:54`).
6. [Fact Checker] check-in fields "readiness, sleep, soreness, note" (Phase 3) — actual scales energy, soreness, sleepQuality plus bodyweight
   (`src/features/today/checkin-form.tsx:40-42`).
7. [Scope Auditor] bodyweight "on the profile" (Phase 3) — lives in
   `bodyweight_entries` (`schema/workouts.ts:423`), written by the check-in.
8. [Fact Checker] onboarding groups (Phase 5) — nine groups in
   `onboarding-form.tsx`, not five.
9. [Contract Verifier] Phase 4 "prescriptions in the snapshot" vs plan
   constraint "no new snapshot key"; snapshot carries one
   `previousPerformance` session (`src/lib/workouts/snapshot.ts:140`),
   insufficient for stall counting → interview question V2.

##### Unverified

- Dataset `data/` JSON filename for Phase 7 (repo listing shows the
  directory; contents read in Phase 7 step 1).
- Exact `EXPLAIN` behaviour of the Phase 6 aggregates on the dev dataset.

#### Questions & Answers

1. **[Architecture]** Which UI primitives should the new look be built from?
   - Options: Copy openGym's controls | shadcn + Radix restyled with openGym
     tokens | openGym controls, Radix Dialog only for sheets
   - **Answer:** Copy openGym's controls
   - **Rationale:** pixel fidelity and no new dependency; accessibility is
     hand-written in the sheet renderer (Phase 2).
2. **[Architecture]** How should the Workout screen get prefilled targets
   offline when the snapshot carries one previous session?
   - Options: Server computes, one new snapshot field | Widen
     previousPerformance to last N sessions and compute on device |
     Online-only endpoint
   - **Answer:** Server computes, one new snapshot field
   - **Rationale:** ships the result, not the history; one versioned
     nullable field with a migration test; relaxes the constraint once.
3. **[Tradeoffs]** Which detail views become sheets and which stay routes?
   - Options: Input flows are sheets, detail pages stay routes | Everything
     openGym does as a sheet becomes a sheet | Sheets only for Workout
   - **Answer:** Input flows are sheets, detail pages stay routes
   - **Rationale:** keeps deep links, back button and the server-rendered
     history detail the finish flow links to.
4. **[Scope]** Until Stats exists, where does History live?
   - Options: Stats tab routes to `/history` from Phase 2 | Keep a History
     tab until Phase 6
   - **Answer:** Stats tab routes to `/history` from Phase 2
   - **Rationale:** one bar change instead of two.
5. **[Scope]** Exercise media: KB URLs only, or openGym's GIF pipeline?
   - Options: Knowledge base URLs only | Add the GIF pipeline as a Phase 7
   - **Answer:** Add the GIF pipeline as a Phase 7
   - **Rationale:** Library and Workout fidelity; licence constraints
     shaped the phase (operator fetch, no redistribution). Effort 18d → 21d.
6. **[Architecture]** Where should theme and accent be stored?
   - Options: Profile columns + localStorage mirror | Device only
   - **Answer:** Profile columns + localStorage mirror
   - **Rationale:** follows the user across devices; mirror avoids the
     flash on static shells.

#### Confirmed Decisions

- V1 primitives: copied openGym controls, no shadcn/Radix — decision 1.
- V2 prescriptions: snapshot field, constraint relaxed once — decision 7,
  Constraints, Phase 4.
- V3 sheets vs routes: input flows sheets, detail pages routes — decision 5,
  Phases 2, 5, 6.
- V4 history tab: Stats slot → `/history` until Phase 6 — decision 4.
- V5 media: Phase 7 added, decision 8 rewritten, effort 21d.
- V6 theme storage: profile + mirror — decision 3 confirmed.

#### Impact on Phases

- Phase 1: LICENSE/licence field are creates; NOTICE gets a planned dataset
  entry for Phase 7.
- Phase 2: preferences route names; migration 0011; `history-link` DOM test
  only; sheet accessibility spelled out.
- Phase 3: check-in fields; bodyweight prompt reads `bodyweight_entries`.
- Phase 4: `set_logs`/`exercise_logs`; prescriptions via snapshot writer and
  version bump; no route.
- Phase 5: detail stays a route; nine onboarding groups; `fields.tsx`
  consumer count and timebox note.
- Phase 6: history detail stays a route; `set_logs` aggregates.
- Phase 7: new.

#### Whole-Plan Consistency Sweep

- Files reread: plan.md, phase-01-start.md, phase-02-foundation.md,
  phase-03-gym-screens.md, phase-04-progression-port.md,
  phase-05-remaining-screens.md, phase-06-stats.md, phase-07-exercise-media.md
- Decision deltas checked: 9 (table names, preferences route, migration
  number, `history-link` callers, check-in fields, bodyweight source,
  onboarding groups, snapshot field, sheets vs routes) plus Phase 7 and the
  effort total
- Reconciled stale references: 14 (`logged_sets` ×3, `/api/profile`,
  `0012`, `history-link` ×4, "readiness", "detail sheet" ×3, "hasaneyldrm
  not used", 18d)
- Unresolved contradictions: 0. Remaining hits for the old terms are inside
  this log or in the Overview's description of the tree as it stands.
