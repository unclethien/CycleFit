---
title: "Brainstorm: openGym's look on CycleFit's backend"
date: 2026-09-03
status: accepted (user, 2026-09-03; three decisions below)
supersedes: plans/reports/2026-08-24-build-vs-opengym-decision.md (verdict and section 4 boundary)
related:
  - plans/260902-1955-phase-03-slice-4b-ai-first-cycle/plan.md
  - plans/260824-1805-cyclefit-whole-app-implementation/plan.md
  - docs/PRODUCT_SPEC.md §4
---

# Brainstorm: openGym's look on CycleFit's backend

## Summary

The user opened with the original brief again ("fork openGym into CycleFit").
Evidence showed the 2026-08-24 decision already rejected a fork for
architectural reasons that still hold, and that two weeks of working software
exist here. Interview narrowed the real driver to openGym's UI and UX. Accepted
shape: keep CycleFit's Next.js app, Postgres, knowledge base, offline sync,
auth and AI chain; rebuild the frontend to look like openGym by copying its
design assets under AGPL; port openGym's progression module as the Phase 4
engine. No fork.

## Contract

**Outcome.** CycleFit looks and flows like openGym on the phone: its design
tokens (light/dark, eight accents), hand-drawn icons, bottom sheets, navigation,
and the Home, Workout, Library, Stats, Settings and Login screens. CycleFit-only
screens (14-day cycle plan, cycle review, AI draft approval, Inspiration Inbox)
are designed in openGym's visual language. Behind the screens nothing changes:
Postgres + pgvector, the 3,240-exercise knowledge base, offline-first logging,
passkeys, the AI safety chain, TrueNAS compose deployment.

**Constraints.**

- Licence: the repository becomes an openGym-derived AGPL-3.0 project. Add
  `LICENSE` (AGPL-3.0) and a `NOTICE.md` crediting openGym (Duarte Santos) and
  MuscleMap (MIT, body paths). Preserve copyright headers where copied files
  carry them. `docs/PRODUCT_SPEC.md` §4 and the 2026-08-24 report's
  "never copy" boundary are superseded by this report.
- Data model stays CycleFit's (14-day cycles, `day_offset` 0-13, modality
  discriminators, idempotent operations). openGym's weekly-routine model is
  not adopted.
- Frontend stack stays Next.js 16 + React 19 + Tailwind v4 + TanStack Query +
  Serwist. openGym tokens map into Tailwind theme variables; openGym views are
  re-implemented against CycleFit's queries, not Zustand.
- `/today` and `/workout` remain `force-static` precached shells; offline
  cold-start journey stays green throughout.
- Dogfood gate 2026-10-15 stands. Sequence protects it: foundation → gym
  screens → 4b UI → remaining screens.
- All existing constraints from the D6 handoff and 4b plan carry over (verify
  gate, no `git add -A`, no plan ids in code, subagents only with approval).

**Non-goals.**

- Forking openGym or running its server. Capacitor/Android app. i18n (twelve
  languages). Importers (FitNotes/Strong/Hevy/Apple Health). Admin dashboard
  parity. Push notifications. Share-a-plan PDF. Body-weight tracking beyond
  what the spec already has.
- Pixel-identical parity on CycleFit-only screens.
- Any change to the AI safety chain or the 4b backend design.

**Acceptance criteria.**

- Side-by-side with the openGym demo, Home/Today, Workout, Library, Settings
  and Login are visually indistinguishable at phone width in both themes and
  one non-default accent; the cycle plan, review and draft screens use the same
  tokens, icons and sheet patterns (screenshots in the plan's reports).
- `pnpm verify`, `pnpm test:integration`, `pnpm test:e2e` green after every
  phase; existing e2e journeys (onboarding, planning, offline workout,
  library) pass with updated test ids where copy changed.
- Lighthouse PWA installability and the offline cold-start e2e unchanged.
- `LICENSE` is AGPL-3.0, `NOTICE.md` present, README states derivation; every
  copied file names its origin in a header comment.
- Phase 4 engine: openGym's `progression.test.js` cases pass against the
  TypeScript port (translated fixtures), plus CycleFit's cycle-level tests.
- 4b plan still completes: onboarding → generated draft → approval → active,
  with the banner and editor rendered in the new look.

## Decisions (user, 2026-09-03)

1. **Shape:** keep CycleFit's backend, data model, offline sync and AI; rebuild
   the Next.js frontend to look like openGym. Reverses the "openGym as UX
   reference only, never copy" boundary; keeps the "never fork" conclusion.
2. **Fidelity / licence:** copy openGym's stylesheet tokens, glyphs, muscle-map
   paths and sheet patterns under AGPL; re-implement views on CycleFit data.
3. **Sequence:** design foundation first (tokens, theme/accent, icons,
   typography, sheets, nav) → Today, Workout, Plan in the new look → 4b UI
   phase → Stats/heatmap/muscle map after the engine feeds them. 4b backend
   phases (1, 2) may run before or alongside the foundation.
4. **Engine:** port openGym's progression module (linear, Greyskull LP, double
   progression, time; stalls, deloads, bodyweight rep ceiling) into
   `src/domain/progression/` as TypeScript, keeping its tests as the spec.
   Replaces most of whole-app Phase 4's engine work.

## Options considered

| Option                                          | Kept                                | Lost                                             | Fails first when                                    |
| ----------------------------------------------- | ----------------------------------- | ------------------------------------------------ | --------------------------------------------------- |
| Fork openGym, port everything into it           | exact UI, engine, importers         | ~27k lines, KB import, offline sync, auth, tests | KB + pgvector need Postgres the JSON-file app lacks |
| Fork as app + CycleFit as brain service         | exact UI; KB, AI, embeddings        | Next.js UI, offline sync, auth                   | two exercise libraries and two auth domains         |
| **Keep CycleFit, copy openGym's look (chosen)** | everything server-side, offline, AI | current UI work; licence freedom                 | screens bound to openGym state shape need adapters  |
| Stay the course                                 | everything                          | openGym look                                     | user does not want to use it                        |

## Evidence

- Prior decision: `plans/reports/2026-08-24-build-vs-opengym-decision.md`
  (accepted; "rewrite wearing a fork costume"; AGPL called a weak argument).
- CycleFit at HEAD 672451c: 156 commits since 2026-08-21, 172 source files /
  27,053 lines, 112 test files, 11 migrations; Phases 1-2 complete, Phase 3
  through D6; 4b plan validated 2026-09-02.
- openGym mirror `arvids-unavailable/openGym`: AGPL-3.0, JavaScript, last push
  2026-08-03; upstream `DuarteSantos8/openGym` no longer resolves. React 19 +
  Vite + Zustand + React Router; `api/server.js` 25.8 KB, deps
  `@simplewebauthn/server`, `web-push`; storage `data/db.json` +
  `state-<user>.json`. Frontend: `index.css` 45 KB, `sheets.jsx` 60 KB,
  `lib/progression.js` 12.9 KB (+18.7 KB tests), `lib/history.js`,
  `lib/onerm.js`, `lib/effort.js`, `lib/body-paths.js` 94 KB (MIT-derived),
  `lib/exercises-data.js` 888 KB (1,324 exercises), views: Admin, History,
  Home, Library, Login, Plan, RoutineEdit, Settings, Stats, Workout.
- CycleFit already has: rest timer, RIR/RPE scales, supersets in the editor and
  workout screens, modality field sets, passkeys, PWA, offline queue.

## Handoff

Next: `/ak:plan` for "openGym look on CycleFit" with a scout phase first
(openGym frontend inventory: tokens, glyph set, sheet API, per-view structure,
interaction patterns; documented into `docs/`), then foundation, gym screens,
engine port, remaining screens. Update the 4b plan: Phase 4 gains a dependency
on the foundation phase; Phases 1-2 unchanged. Sync `docs/PRODUCT_SPEC.md` §4,
`README.md` status and licence, and the whole-app plan's Phase 4 row in the
first cooked phase.

## Unresolved questions

1. Copy openGym's exercise GIF/image media pipeline (hasaneyldrm dataset, CC)
   for the 1,324 overlapping exercises, or keep the knowledge base's demo URLs
   only? Affects Library and Workout screen fidelity.
2. Effort ceiling before re-deriving the 2026-10-15 gate: if foundation plus
   gym screens exceed two weeks, which screens drop to "tokens only"?
