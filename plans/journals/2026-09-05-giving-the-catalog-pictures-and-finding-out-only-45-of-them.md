---
title: "Giving the catalog pictures, and finding out only 45 of them exist"
date: 2026-09-05
summary: "Shipped the exercise media pipeline: matcher, operator fetch command, confined /media route and the ported openGym Media components — and reported the real 45-of-3,240 overlap instead of the ~1,000 the plan predicted."
---

# Giving the catalog pictures, and finding out only 45 of them exist

## What happened

Phase 7 of the openGym look plan, the last one: give Library rows, the
exercise detail route and the Workout card the animated demonstrations
openGym shows, from the same dataset openGym uses.

The licence decided the shape before any code did. The dataset's code and
data are MIT; its media is © Gym visual, redistributed there by
permission, and its own LICENSE says cloning grants no licence to the
media. openGym answers that by never shipping it — a script downloads
onto the self-hoster's machine on first run. So does CycleFit now:
`pnpm media:fetch`, nothing in git, nothing in an image, attribution on
the row and on the screen.

Four pieces: a pure matcher, a resumable fetch command, a `/media/`
route, and the ported `Media` and `Thumb` components.

## The number

The plan predicted "order of 1,000 matches out of 3,240" and set a risk
trigger at "far below ~800". The real overlap is 45.

Not a matcher defect — I checked, with three independent measurements.
openGym's catalog _is_ that dataset, so its coverage is total by
construction. CycleFit's catalog is functional-fitness: clubbell,
macebell, sandbag, kettlebell flows the gym-machine dataset has never
heard of. 45 is the honest intersection, and the 45 are almost all the
compound barbell lifts, which is the useful half.

Asked rather than assumed. The answer was to ship the pipeline and
report the real count, so the docs say 45 in five places and the match
report keeps the whole table.

## Decisions

- Storage layout `exercises/<exercise-id>/<sha7>-<dataset-file>`, so the
  serving route needs no dataset lookup, a re-fetch at a newer commit
  writes new names rather than new bytes at old ones (which is what lets
  the route answer `immutable`), and deleting an exercise takes its
  directory with it.
- `serve.ts` holds no `server-only` import and reads no environment, so
  every confinement rule is unit-testable without a volume to test
  against. The route supplies the root.
- openGym's click-div became a real button. Nested buttons are invalid
  HTML, so the size toggle is a sibling rather than a child. Recorded in
  the derived-file header, because that is the kind of adaptation that
  looks like sloppy porting a year from now.
- The size preference lives in `localStorage`, not a profile column: it
  is about how big a phone screen is, not about who the person is.

## What review caught

`DONE_WITH_CONCERNS`, four items, all fixed before the commits.

The one worth keeping: path confinement was purely lexical. Every
segment is whitelisted and the resolved path has to land inside the
root — but a name that is lexically inside can still be a symlink
pointing out, and `createReadStream` would follow it. Nothing writes a
symlink into that volume today. The check is there so that staying true
is not a condition of the confinement holding, and so that a future
upload feature has to break it deliberately.

The e2e traversal assertion was the honest embarrassment: it requested
`/media/../../etc/passwd` unauthenticated and accepted 401 or 404, which
it would have done with the confinement code deleted. Measuring what
actually happens was more interesting than the test: the server decodes
and normalizes the dot-segments away, so the request is for
`/etc/passwd`, which is not a route — 404, before any handler, before
the session check. An encoded traversal cannot reach the route at all.
The test now pins that fact and points at the unit tests for the rules
themselves.

Also fixed: a comment claiming rows keep the terms they were written
under while the code rewrote them on every run (the comment was wrong,
not the code), and a concurrency caveat for an operator command whose
row check is a read followed by a write with no unique key behind it.

## Verification

`pnpm verify` green — 1,314 unit and dom tests, `/media/[...path]`
dynamic in the route table, the worker precaching 45 URLs at 1.67 MB.
Integration 444 across 26 files. e2e 31. A real fetch against the dev
database after a verified backup: 45 matched, 90 files, 4.6 MB, and a
second run downloaded nothing and duplicated nothing.

Eight phone-width screenshots in both themes. Getting them took two
discoveries: the theme mirror in `localStorage` is overwritten during
hydration by the profile's own answer, so the screenshot pass has to
write through the preferences endpoint; and the detail route does not
bounce an un-onboarded user, so the flow had to navigate to onboarding
explicitly.

## Next steps

- The plan sync-back records the phase and closes the plan.
- Review surfaced eight findings in files outside this phase's diff —
  progression labelling, a stats repository join that drops unmapped
  exercises with a UTC/local day window mismatch, a personal-record check
  reading the wrong field, a stranded sheet state, a removed busy guard.
  They are logged with file and line in the sync report as follow-up
  candidates, not smuggled into this phase.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
