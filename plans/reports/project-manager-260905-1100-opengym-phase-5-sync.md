Plan sync-back: Phase 5 done in
plans/260903-0934-opengym-look-on-cyclefit/

## Files edited (plan docs only, no code touched)

### phase-05-remaining-screens.md

- Front matter: `status: pending` -> `done`, added `completed: 2026-09-05`.
- Overview: added "Not triggered" note — Phase 3 finished 2026-09-03,
  before the 2026-09-26 timebox cut, so Login/Register and onboarding got
  the full rebuild, not tokens-only.
- Implementation Steps 1-5: all marked done with commit hashes (`eb86e8b`,
  `5928dee`, `2e4d22d`, `25140a8`); step 2 flags the NOTICE.md-bundling
  deviation inline.
- Success Criteria: all 4 ticked with evidence (screenshot count/paths,
  test-id changes, grep-clean fields.tsx removal, 30/30 Playwright).
- Added "Delivered (2026-09-05)" section: 4 commits, verify/DOM/unit/e2e
  counts, links to 5 review/test reports.
- Added "Deviations from this file's plan text" section, 6 items: (a)
  NOTICE.md read at request time not bundled, (b) Login has no username
  field (only Register does), (c) equipment picker stayed preset-chips not
  a Check-list sheet, (d) new `src/app/onboarding/layout.tsx` to mount the
  sheet host (found+fixed in review), (e) chip markup duplicated between
  day/equipment pickers (accepted Low), (f) file-naming drift —
  `exercise-cards.tsx`/`exercise-table.tsx`/`exercise-pagination.tsx` never
  existed; everything lives in `exercise-list.tsx`.
- Risk Assessment: timebox risk annotated "did not fire."

### plan.md

- Overview: "4 of 7 phases done" -> "5 of 7", added Phase 5 commit list,
  "Phases 5-7 not started" -> "Phases 6-7 not started."
- Phases table: row 5 status `Pending` -> `Done`.
- Post-table paragraph: rewrote to record Phase 5 finished 2026-09-05
  (Library/Settings/Login/Register/onboarding rebuilt, fields.tsx gone,
  timebox not triggered for either phase).
- Cook order: "...4 (done), 5, 6, 7... Next: Phase 5" -> "...4 (done), 5
  (done), 6, 7. Phase 6 depends on 4 and 5, both done, so it is next."
- Success Criteria: screenshot criterion flipped `[ ]` -> `[x]` (Phase 3's
  23 shots + Phase 5's 22 shots in `reports/screens-phase-05/`, noting no
  comparison note exists for Phase 5's set); `pnpm verify`/e2e criterion
  numbers refreshed to Phase 5 state (97 files/1164 tests, DOM 43/402, unit
  54/762) but left `[ ]` — criterion covers every phase, Phases 6-7 haven't
  run.
- Unresolved questions: added item 2, the missing Phase 5 comparison note.
- No effort/progress front-matter field beyond the Overview paragraph
  existed to refresh (checked, none found).

### phase-06-stats.md, phase-07-exercise-media.md

- Read in full; checked every reference to Phase 5 outputs (thumbnail
  slot, `fields.tsx`, DESIGN_SYSTEM rows). Phase 7's "thumbnail slot Phase
  5 left" is accurate — verified `src/features/exercises/exercise-list.tsx`
  and `exercise-detail.tsx` both carry a `.thumb.thumb-x` div. Neither file
  references `fields.tsx`, old exercise-file names, or anything Phase 5
  changed falsely. No edits needed; nothing changed in these two files.

## Criteria state per phase

- Phase 1: Done, all criteria met (unchanged this session).
- Phase 2: Done, all criteria met (unchanged this session).
- Phase 3: Done, all criteria met (unchanged this session).
- Phase 4: Done, all criteria met (unchanged this session).
- Phase 5: Done, all 4 own criteria ticked with evidence; 4 commits
  verified against `pnpm verify`, DOM, unit, Playwright and 5 review/test
  reports; 6 deviations recorded, all either fixed pre-commit or accepted
  as Low with a stated reason.
- Phase 6: Pending, not started. Depends on 4+5, both done — unblocked,
  next in cook order.
- Phase 7: Pending, not started. Depends on 3+5, both done — unblocked but
  P3, first cut under the timebox rule if it fires.

## Blockers

None. Phase 6 is fully unblocked and next.

## Unresolved questions

1. Phase 5's 22 screenshots (login, register, settings, settings-licence,
   security, security-passkey-sheet, library, library-facet-sheet,
   library-detail, library-new, onboarding x2 themes) have no side-by-side
   comparison note against openGym's demo, unlike Phase 3's
   `comparison.md`. Worth writing one before closing the plan-level
   screenshot criterion for good, or explicitly accept the shots alone.
2. Gym visual's media licence question from the original plan (Phase 7,
   plan.md item 1) is unrelated to Phase 5 and remains open as before.

**Ask the main agent to keep going: Phase 6 (Stats — heatmap, muscle map,
1RM, history) is next and fully unblocked (depends on Phases 4 and 5, both
done). Finish the plan — do not stop at Phase 5. Phase 7 (exercise media)
follows and is the first thing to drop only if the timebox forces a cut.**

Status: DONE
Summary: phase-05-remaining-screens.md and plan.md updated to reflect Phase
5 complete (status, criteria, evidence, deviations); phase-06-stats.md and
phase-07-exercise-media.md checked, no false Phase-5 references found, no
edits needed.
Concerns/Blockers: none. Unresolved: missing Phase 5 screenshot comparison
note (see above).
