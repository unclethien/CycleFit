# Phase 3 screens against openGym

Captured at 390 × 844 through Playwright on the standalone build, theme set on
`document.documentElement.dataset.theme`. openGym's hosted demo no longer
resolves and the mirror is source only, so the comparison below is against
openGym's own markup and stylesheet at
`arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670`, class by
class, rather than against a running instance.

## Files

| Screen           | Light                                       | Dark                        |
| ---------------- | ------------------------------------------- | --------------------------- |
| Today            | `today-workout-light`, `today-resume-light` | `today-workout-dark`        |
| Today, no cycle  | —                                           | `today-none-dark`           |
| Check-in sheet   | `today-checkin-light`                       | `today-checkin-dark`        |
| Workout          | `workout-light`                             | `workout-dark`              |
| Finish sheet     | `workout-finish-light`                      | `workout-finish-dark`       |
| Weigh-in sheet   | `workout-bodyweight-light`                  | `workout-bodyweight-dark`   |
| Substitute sheet | —                                           | `workout-substitute-dark`   |
| Plan list        | `plan-list-light`                           | `plan-list-dark`, `-empty-` |
| Cycle editor     | `plan-editor-light`                         | `plan-editor-dark`          |
| Exercise sheet   | `plan-settings-light`                       | `plan-settings-dark`        |
| Group sheet      | —                                           | `plan-group-dark`           |
| Picker sheet     | —                                           | `plan-picker-dark`          |
| Draft actions    | —                                           | `plan-actions-dark`         |

## Matches

- **Header.** `.hdr` with a 34px `h1`, `.sub` underneath and a 36px round
  `.iconbtn` on the trailing edge, exactly as `Home.jsx` and `Plan.jsx` build
  it. The editor uses `RoutineEdit.jsx`'s variant: a leading chevron button,
  then the title.
- **Lists.** `.list` of `.item` at 60px minimum height, `.lrow-i` icon tile,
  `.tt` over `.ss`, trailing `.tag` and `.chev` — the routine list of
  `Plan.jsx` and the exercise list of `RoutineEdit.jsx`.
- **Grouping.** `.ss-label` bracket over `.item.in-ss` rows with the 3px accent
  inset, copied from `RoutineEdit.jsx`'s superset markup; the active workout
  uses the heavier `.ss-card` treatment from `Workout.jsx` for the same idea.
- **Sheets.** Bottom sheets with the grab handle and an `h3` title, centre
  sheets for confirms and timers, `.sect-b` row groups and `.cfgrow` steppers
  as `sheets.jsx` lays out `ExConfig`.
- **Controls.** Segmented, Stepper, Switch, SelectRow, Button and the search
  field render from the ported `components/ui.jsx` markup, so weights, radii
  and press states come from openGym's own rules rather than a copy of them.

## Deliberate differences

- **Five-slot tab bar** with a centre Start button, per plan decision 4; the
  bar is CycleFit's own and openGym's `TabBar.jsx` supplies its look.
- **The cycle editor has no counterpart.** openGym edits an open-ended routine;
  CycleFit edits a fixed fourteen-day cycle, so the editor is a list of day
  cards in openGym's grammar rather than a port of `RoutineEdit.jsx`.
- **No body map, thumbnails or glyph picker.** The muscle map belongs to phase
  6 and exercise media to phase 7, so rows carry an icon tile where openGym
  shows an animation, and days are named rather than given a glyph.
- **Plan list groups by status.** openGym has one flat routine list; a cycle
  has a lifecycle, so Active, Drafts and Done are separate sections.
- **Targets live in a sheet.** openGym configures an exercise in
  `exConfigSheet`; CycleFit does the same, which moved the rep and load boxes
  off the day card and into `exercise-settings-sheet.tsx`.

## Not matched

Nothing outstanding at this width. The two screens that still carry CycleFit's
older look, Library and Settings, belong to phase 5.
