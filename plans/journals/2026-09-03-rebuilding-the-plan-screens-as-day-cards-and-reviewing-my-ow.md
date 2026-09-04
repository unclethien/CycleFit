---
title: "Rebuilding the plan screens as day cards, and reviewing my own work when the subagents died"
date: 2026-09-03
summary: "Ported the cycle list and editor into openGym's grammar, moved every target edit into sheets, and closed out the screens phase after a rate limit took the review subagents out."
---

# Rebuilding the plan screens as day cards, and reviewing my own work when the subagents died

## What happened

The last slice of the screens phase turned CycleFit's cycle list and editor into
openGym's Plan and RoutineEdit. The list became a Server Component printing
`.item` links grouped under Active / Drafts / Done; the editor became fourteen
day cards, each a `.card.daycard` whose exercises are rows rather than nested
forms.

The structural change was moving every target edit out of the day card and into
a sheet. `exercise-settings-sheet.tsx` and `group-settings-sheet.tsx` are new,
the exercise picker was rewritten against `SearchField`, and the day card now
only renders rows and opens things. Because the sheet stack mounts in
`(app)/layout.tsx` outside the screens' providers, the sheets take `form` as a
prop instead of reaching for context.

Three things bit during the work:

- `DescribedExercise` in the new `src/lib/cycles/describe.ts` failed to typecheck
  against react-hook-form's input type, which makes every planned-exercise field
  optional. Every field on the type had to become optional too.
- The "rest day still carries exercises" test could not find its error. RHF files
  an array-level error under `exercises.message`, not `exercises.root.message`,
  when the rows are not registered inputs — and after the sheet move they are
  not. The day card now reads all three places the resolver may use.
- A stepper cleared to `0` instead of `null`, which is a different thing to say
  about an optional target. `Stepper` gained an opt-in `nullable` that forwards
  to `NumberField`.

Both required review subagents were killed by an API rate limit mid-run, so I
reviewed the slice myself and said so in the report rather than presenting
delegated work that never happened. That self-review found a real regression:
`.exrow .ss-label { min-height: 28px }` was quietly overriding the global 44px
tap-target floor, so the superset bracket had become a control too small to hit.
It also found a `Set` being mutated during render to decide which row draws the
bracket, replaced with a map computed before render.

Closing out the phase, a sync-back agent walked the plan files. It was strict in
the right way — it refused to tick the screenshot criterion because Library,
Settings and Login shots do not exist yet, and refused the "green after every
phase" criterion because it spans phases that have not run.

## Decision

Sheets, not inline expansion, for every target edit. The day card stays a list of
rows, which is what makes fourteen days legible on a phone; the cost is that
sheet content needs its props passed explicitly, since it renders outside the
screen's provider tree.

Left in place deliberately: `formatDateRange` runs inside a Server Component, so
its month names follow the server's locale rather than the reader's. There is no
per-user locale to thread down and nothing re-renders the list on the client, so
this is recorded rather than fixed.

## Next steps

Four phases remain and none has started: the progression engine port (no
`src/domain/` yet), Library / Settings / Login / onboarding, stats, and the
exercise media pipeline. The sync-back agent suggested continuing straight
through all four; that is well past the approved slice and is left to schedule.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
