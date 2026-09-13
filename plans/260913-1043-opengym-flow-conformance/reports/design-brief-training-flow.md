# Design brief — training flow (Today/idle Start, focused workout, overview)

Prepared with `ak-frontend-design` in **reference-adaptation / product** mode, as
`plan.md` requires. The openGym-derived system in `docs/DESIGN_SYSTEM.md` and
`src/app/globals.css` is the contract; the skill's from-scratch rules (seeded
direction menu, font/palette selection, marketing hero rules, eyebrow rationing)
yield to it. No new brand, no new token, no new font.

## 1. Design read

Reading this as: a **product UI** (the logger) for a person mid-set on a phone in
a gym, in the iOS grouped-list language inherited from openGym, leaning
existing-system adaptation rather than new art direction.

Dials, from the skill's `dashboard/product UI` preset: **variance 3, motion 2,
density 6**. Motion values are already fixed by the system (`--fast 140ms`,
`--med 220ms`, `--ease cubic-bezier(.32,.72,0,1)`), and the copied
`prefers-reduced-motion` rule already zeroes every transition globally.

## 2. Thesis

One thing at a time, with the whole session one tap away. The current set and
its controls own the viewport; position, progress and the way out stay pinned at
the top; the overview is a peer view of the same mounted tree, not another
screen. The memorable element is that **nothing you typed ever disappears when
you move** — focus is a visibility change over one stable component tree.

The form comes from the content: a workout is already a sequence of units
(`blocksFor` returns exactly one block per exercise or per superset/circuit), so
the navigation unit is the block, not the card.

## 3. Idle `/workout` — Start destination

Today's plan is the content, and `WorkoutCard` already renders every state of it
(loading, in-progress/Resume, no plan, completed, rest, planned + Start). Reuse
it rather than restating the states.

```
.page
├── .hdr            "Workout"            [house iconbtn → /today]     (unchanged)
├── <FailedOperations ops>                                            (stays FIRST)
└── <WorkoutCard />  ← the single primary action for every state
     • planned   → Day n of 14 · N exercises · ~M min, plan list, [Start] tag
     • active    → "Workout in progress" [Resume] tag
     • rest      → moon tile, "Rest day", recovery copy
     • no plan   → calendar empty + [Plan a cycle] primary
     • completed → [View workout]
```

Annotations:

- `FailedOperations` stays **above** the card and outside every conditional. A
  recovery surface that only exists beside an active workout disappears exactly
  when it is the only way out (the existing comment at `workout-screen.tsx:404`
  makes this point; keep it true).
- "Back to today" stops being the only action. Keep the house `iconbtn` in
  `.hdr` as the quiet way back, so nothing is lost.
- No new copy, no new class. Density comes from `WorkoutCard`'s existing
  `.card` + `.plan-list` + `.today-row`.
- Touch: `.today-row` is already a full-width row; the `.tag acc` "Start" is a
  label inside it, not a second target.

## 4. Focused workout — layout

Focus unit = one `WorkoutBlock`. Chrome above the unit, nothing below it but the
unit and the endings.

```
.page
├── .hdr.workhdr (sticky)   [×] abandon | title · elapsed · d/t sets | [✓] finish
├── .wprog                  ▓▓▓▓▓░░░░░░░░  (session-wide, unchanged)
├── <FailedOperations>
├── <TimerBar>              rest/next-up, session-wide — NEVER inside a unit
├── wake-lock ghost row                                      (unchanged)
│
├── .wfocus-bar   ← NEW, one row, 44px targets
│     [‹]  "Exercise 3 of 7"  ·  "2/3 sets"      [ Focus | Overview ]
│      ^prev        ^position       ^unit progress    ^.seg.seg-inline
│                                            [›]next
│
└── <ol data-testid="workout-exercise-list">   ← ALL blocks always mounted
      li[hidden]  block A      (display:none via [hidden], out of a11y tree)
      li          block B      ← the focused one
      li[hidden]  block C
      …
    [Finish workout / Finish workout early · n/m exercises]
```

Annotations:

- **`.wfocus-bar` is the only new class.** It is a `.row` with
  `justify-content: space-between`, `gap: 8px`, `margin-bottom: 12px`. Prev/Next
  are existing `.iconbtn` (already ≥44px); the Focus/Overview switch is the
  existing `Segmented` control with `.seg-inline`, which is what every other
  two-way choice in the app already uses (Units, Effort per set, Coach length).
  No new control, no new motion: `.seg-sel` already slides at `--med`/`--ease`.
- **Position text** is `Exercise k of n` for an ungrouped block and
  `Superset A · 2 exercises` / `Circuit B · 3 exercises` for a group, using
  `block.label` and `block.group.kind` that `blocksFor` already computes. Unit
  progress (`2/3 sets`) is counted from the block's own set logs, so a superset
  reports the group's total, matching "rest after all".
- **Hiding is `hidden`, not unmounting.** `SetRow` owns unfinished draft text in
  local React state; conditional rendering would drop it. `globals.css` already
  ships `[hidden] { display: none }` semantics through the browser default, and
  `hidden` removes the subtree from layout, keyboard order and the a11y tree in
  one attribute. This is the invariant the whole feature rests on.
- **Overview** flips every `li` visible and shows the existing full list exactly
  as it renders today, plus a per-block "Focus" affordance. The block header row
  (`.ss-hd` for groups, `.exname` for singles) is the target; add a trailing
  `.iconbtn` with `chevronRight` rather than making the whole card a button —
  the cards contain inputs, and a button wrapping inputs is invalid.
- **The chrome never moves between views.** Header, progress, failed operations,
  timer bar, wake lock and the finish button are siblings of the list in both
  modes, so switching cannot restart a timer or hide a way out.

## 5. Interaction rules

| Event                   | Behaviour                                                                                                                                                                                          |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh mount             | Focus the first block with an unfinished set; if all complete, the last block.                                                                                                                     |
| Complete a set          | Saved/pending feedback on the row. **No auto-advance**, no jump to a superset partner. Keyboard focus stays on the completion control, or the nearest visible control in that row if it goes away. |
| Prev / Next             | Moves whole units. Disabled at the ends (`disabled`, not hidden, so the bar does not reflow).                                                                                                      |
| Overview → Focus        | Selecting a block focuses it and returns to Focus. Selection is session-local UI state, never a database field.                                                                                    |
| Focused unit disappears | Select the nearest valid neighbour, preferring the following block.                                                                                                                                |
| Running work timer      | Owned by `workout-screen`, unaffected. The timer sheet is a locked centre sheet above everything, so view switching cannot dismiss it.                                                             |
| Rest timer              | `TimerBar` is outside the list; switching views cannot restart or reset it.                                                                                                                        |
| Reduced motion          | Nothing to add; the global rule already disables the `.seg-sel` slide.                                                                                                                             |

## 6. What this brief deliberately does not do

- No auto-advance on completion. It is the upstream behaviour people most often
  fight, and it would silently move the screen out from under a correction.
- No per-unit finish/abandon. Those stay session-level.
- No new persistence for focus position. A reload landing on the first
  unfinished unit is correct and costs nothing.
- No exercise reordering, no Library-to-draft insertion. Both are named in
  `plan.md` as separate product choices.

## 7. Self-review against the skill's gate

Applicable items (product register, existing system):

- Spacing values used: 8/12/16 — all on the 4pt scale. ✅
- One new class, no ad-hoc hex, every colour a token (`--acc`, `--label-2`,
  `--surface-3`). ✅
- One depth strategy per surface: the list keeps `.ss-card`'s inset ring; the
  focus bar adds none. One radius system: untouched. One theme: untouched. ✅
- Interactive states: `.iconbtn` and `.seg button` already ship hover/active;
  `:focus-visible` is global. Targets ≥44px (`.iconbtn` 44, `.seg-inline` rows
  sit in a 44px bar). ✅
- No `transition: all`; motion reuses `--med var(--ease)`. Reduced-motion
  alternative already global. ✅
- Content visible without JS animation; `hidden` is state, not a transition. ✅
- 375px: the focus bar is `[icon][text flex-1][seg][icon]`; the text truncates
  with the existing `.workhdr-t` ellipsis pattern rather than wrapping. ✅
- Em-dashes in visible UI copy: 0. ✅

Not applicable in this register, and stated rather than silently skipped: seeded
direction/font/palette selection, hero rules, eyebrow rationing, imagery,
layout-family quota. The plan overrides these; the system is the reference.

## 8. Known limitations

- This brief is source-grounded, not render-verified. Phase 4 owns fresh 375px
  and 1280px captures in light and dark, and may correct it.
- Mounting every unit is the accepted cost of draft retention. If a very long
  session measurably regresses, the plan requires an explicitly scoped
  draft-lifting design before the contract changes; it is not a licence to
  unmount.
