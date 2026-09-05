---
title: "Finishing the stats screen: a server component that could not read its own tab list"
date: 2026-09-05
summary: "Shipped the openGym stats screen — heatmap, body map, 1RM curves and history — and learned that every export of a client module is a client reference on the server."
---

# Finishing the stats screen: a server component that could not read its own tab list

## What happened

Phase 6 of the openGym look plan is done and committed. `/stats` now holds four
readings behind a segmented control: an activity grid over the last half year
with the window's totals above it, a body figure shaded by where the training
went, one lift's estimated-1RM curve, and the session history that used to have
its own route. Four SQL aggregates back it, reusing the existing Epley
estimator so a curve and a set's own readout cannot disagree.

The expensive bug of the session was a 500 on `/stats` that only showed up in
end-to-end. The page is a Server Component and it imported `STATS_TABS` from
the screen module to validate `?tab=`. That module is `"use client"`, and every
export of a client module is a client reference on the server — not an array, a
reference object. Reading it faulted the route at request time. The fix was a
four-line module with no directive that both sides import. It cost a rebuild
and a re-run to find, because Playwright serves a prebuilt artifact and the
first re-run tested the old bundle.

Two smaller traps, both in the screenshot pass. Setting `dataset.theme` by hand
produced byte-identical light and dark pairs, because the profile sync
overwrites it on mount; the theme had to be written to the database instead.
And every seeded history row read "Unplanned workout" despite a passed-in
snapshot, because a before-insert trigger derives that name from the workout
day. Seeding a cycle and three named days fixed it.

## Decision

The reviewer wanted the body map's interactive SVG to stop claiming
`role="img"`. That role presents a drawing as one flat picture and hides its
subtree, so every region button underneath would be reachable by Tab and
announced as nothing at all. It is now `group` when the regions can be opened
and `img` when they cannot.

The activity grid went the other way. Its squares are not focusable and only
the days with training in them carry an accessible name; the empty ones are
hidden. A hundred and eighty dates read out one at a time is not a reading of
anything, and "nothing on this day" is the one thing the shape of the grid
already says.

Adjusting the open segment when the server hands down a new tab moved out of an
effect and into the render body. The lint rule that flagged it was right for
the wrong reason: an effect would have painted the stale segment first and then
swapped it, which is a visible flash of the reading the reader just left.

## Next steps

Phase 7, the exercise media pipeline, is the last phase in this plan and is
unblocked.

One follow-up is recorded but deliberately not fixed here: the shared query-key
factories are not scoped by user id, and the query client is a module singleton
that is never cleared on sign-out. A second user on the same device could
briefly read the first user's cached data. It predates this work and is
repo-wide, so it wants its own look rather than a corner of a stats phase.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
