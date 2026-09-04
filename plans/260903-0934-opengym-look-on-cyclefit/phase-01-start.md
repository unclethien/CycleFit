---
phase: 1
title: "Licence, inventory and design-system doc"
status: completed
priority: P1
effort: "1d"
dependencies: []
---

# Phase 1: Licence, inventory and design-system doc

## Overview

Make the derivation legal and documented before any copied line lands: AGPL
licence and notices, the openGym source snapshot pinned by commit, a
design-system document that inventories exactly what will be copied and how
it maps onto CycleFit, and the sync-back edits to the spec and the two
related plans. No product code changes.

## Requirements

- Functional:
  - `LICENSE` becomes the full GNU AGPL-3.0 text. `package.json` `license`
    field becomes `AGPL-3.0-or-later`.
  - `NOTICE.md`: CycleFit copyright line; "derived from openGym, Copyright
    (C) 2026 Duarte Santos, AGPL-3.0, source
    `github.com/arvids-unavailable/openGym` at commit `<sha>`"; MuscleMap
    (Melih Colpan, MIT) for `body-paths`; a "planned" entry for
    `hasaneyldrm/exercises-dataset` (MIT for data, media © Gym visual under
    its own terms) that Phase 7 turns into a full notice.
    <!-- Updated: Validation Session 1 - Phase 7 media pipeline accepted -->
  - A copied-file header convention, documented and enforced by a unit test
    that scans `src/**` for files whose first comment contains
    `Derived from openGym` and asserts each also names the path and commit:

    ```ts
    /**
     * Derived from openGym (arvids-unavailable/openGym@<sha>)
     * frontend/src/components/Icon.jsx — GNU AGPL-3.0-or-later.
     * Copyright (C) 2026 Duarte Santos; modifications Copyright (C) 2026 CycleFit.
     */
    ```

  - `docs/DESIGN_SYSTEM.md` (new, ≤ 400 lines): token table (openGym name →
    value dark/light → CycleFit `@theme` alias), accent table with `--on-acc`
    per accent and theme, geometry and motion tokens, primitives inventory
    (each `ui.jsx` export → target file and props), sheet API, icon name
    list, tab bar spec, screen grammar (Section/Row lists, card, segmented,
    stepper), and a "what is copied vs rebuilt" table per phase.
  - `docs/PRODUCT_SPEC.md` §4 rewritten: openGym is the design source; copy
    with header; never fork; data model and backend stay CycleFit's.
  - `README.md`: licence badge and one derivation paragraph; status line.
  - Sync-back: `plans/260902-1955-phase-03-slice-4b-ai-first-cycle/plan.md`
    (relation note) and its `phase-04-onboarding-flow-and-review.md`
    (dependency on this plan's Phase 2); whole-app `plan.md` Phase 4 row and
    `phase-04-deterministic-engine-and-cycle-review.md` overview note that
    the engine is delivered by this plan's Phase 4.
- Non-functional: no runtime code changes; `pnpm verify` green (prettier
  runs over `docs/` and `plans/`).

## Architecture

```
LICENSE, NOTICE.md, README.md, package.json.license
docs/DESIGN_SYSTEM.md            inventory + mapping (source of truth for Phases 2-6)
docs/PRODUCT_SPEC.md §4          derivation rule
tests/unit/derived-file-headers.test.ts   header convention guard (passes trivially now)
```

The openGym snapshot is read through the GitHub API at the pinned commit; no
clone is kept in the repo and no directory of openGym source is vendored.

## Related Code Files

- Create: `LICENSE` (absent today), `NOTICE.md`, `docs/DESIGN_SYSTEM.md`,
  `tests/unit/derived-file-headers.test.ts`
- Modify: `package.json` (add the `license` field; none exists), `README.md`,
  `docs/PRODUCT_SPEC.md`,
  `plans/260902-1955-phase-03-slice-4b-ai-first-cycle/plan.md`,
  `plans/260902-1955-phase-03-slice-4b-ai-first-cycle/phase-04-onboarding-flow-and-review.md`,
  `plans/260824-1805-cyclefit-whole-app-implementation/plan.md`,
  `plans/260824-1805-cyclefit-whole-app-implementation/phase-04-deterministic-engine-and-cycle-review.md`
- Delete: nothing

## Implementation Steps

1. Record the mirror's head commit
   (`gh api repos/arvids-unavailable/openGym/commits?per_page=1`) in
   `NOTICE.md` and at the top of `docs/DESIGN_SYSTEM.md`. There is no
   `LICENSE` file today (verified); create it from
   `gh api repos/arvids-unavailable/openGym/contents/LICENSE`.
2. Write `NOTICE.md` and the README paragraph; set the package licence field.
3. Write `docs/DESIGN_SYSTEM.md` from the pinned source: `index.css` lines
   20-113 for tokens, the class list for component styles, `ui.jsx`,
   `useUI.js`, `Icon.jsx` `ICON_NAMES`, `TabBar.jsx`, and the seven views
   for screen grammar. Include the `@theme` alias table from plan decision 2
   and the tab-bar decision 4.
4. Rewrite spec §4; add the header-guard unit test.
5. Sync-back edits to the two other plans (see Requirements). Run
   `ak plan reindex --apply`.
6. `pnpm verify`. Commit: `docs(license): derive CycleFit from openGym under
AGPL and document the design system`.

## Progress Notes

- **Done, 2026-09-03, commit `8fe34d2`.** The commit adds the full AGPL-3.0
  `LICENSE` (661 lines), `NOTICE.md`, the `license: "AGPL-3.0-or-later"` field
  in `package.json`, the AGPL badge and derivation paragraph in `README.md`,
  `docs/DESIGN_SYSTEM.md`, and the rewritten spec section, alongside
  `tests/unit/derived-file-headers.test.ts` which enforces the origin header on
  every derived file.

## Success Criteria

- [x] `LICENSE` is AGPL-3.0; `NOTICE.md` names openGym, the commit and
      MuscleMap; README states the derivation.
- [x] `docs/DESIGN_SYSTEM.md` contains the token alias table, primitives
      inventory, sheet API, icon list and tab-bar spec.
- [x] Spec §4 no longer forbids copying; it states the header rule.
- [x] The two related plans reference this plan where stated.
- [x] `pnpm verify` green.

## Risk Assessment

- **Licence text drift.** Copy the licence from the pinned openGym commit,
  not from memory. Signal: `LICENSE` diff against the GNU canonical text.
- **Inventory incomplete.** Later phases discover an unlisted class or
  control. Response: add it to `DESIGN_SYSTEM.md` in that phase; the doc is
  living, the plan is not blocked.
