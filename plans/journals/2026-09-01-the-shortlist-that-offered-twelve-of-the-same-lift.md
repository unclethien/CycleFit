---
title: "The shortlist that offered twelve of the same lift"
date: 2026-09-01
summary: "Slice D4.3: pain flag and substitution; the ranking that was correct and useless, and five tests that passed for the wrong reason"
---

# The shortlist that offered twelve of the same lift

## What happened

Phase 3 slice D4.3 — `flag_pain` and `substitute_exercise` — in nine commits,
`0876dba`..`a3a2229`. `pnpm verify` exit 0 throughout, from 48 files / 574 tests
to 52 / 616; integration 20 files / 303 tests.

Both server appliers already existed, so this was the client half: two writers,
two projection appliers, a snapshot field carrying a shortlist, and a picker.

## The finding the plan turned on

Drizzle omits an `undefined` value from the `SET` clause. So server-side, an
absent `note` or `reason` **leaves the existing column alone** — and the obvious
client mirror, `payload.x ?? null`, clears it. Nothing type-checks that, no test
existed for it, and the divergence would only surface after a drain replaced one
answer with the other. Two tests pin it now, each confirmed red against the
`?? null` form. An advisory pass verified the premise against drizzle-orm 0.45.2
upstream rather than taking my word for it, which is the right way round.

The trap generalises: any future applier taking an optional field inherits it.

## The measurement that changed the design, and the one it missed

The handoff proposed bounding offline substitution candidates by "same modality
and laterality". Measured, that is 1,534 rows for the commonest bucket — the
IndexedDB replica PRODUCT_SPEC §14 forbids. With the predicate "every equipment
this exercise needs is owned", 1,350 of 3,240 active exercises are performable
and the worst pre-cap pool is 259. So a hard cap does the bounding, not the
category, and the empty-picker risk was disproved rather than assumed.

That measurement caught the _size_ problem and missed the _diversity_ one. It
took seeding a real cycle and looking at real output to see it: a barbell bench
press offered twelve barbell permutations differing only by grip and bench
angle. The first dumbbell alternative ranked 27th; every ring variant ranked past
30; all cut. `order by name` is deterministic, which the snapshot needs — but a
name begins with its equipment, so alphabetical order concentrates every slot on
one family. Somebody substitutes because the barbell is taken. The shortlist
answered a question nobody asked, and the picker's filter box made it worse by
searching only those twelve while twenty-five valid alternatives sat outside
them.

Ranking within equipment family, cap unchanged, and the same bench press now
offers a dumbbell bench press, an EZ-bar close grip, a bodyweight decline push-up
and ring push-ups across seven families.

**The correct answer that would have been wrong.** The obvious next step is to
filter by shared muscle. Measured against a barbell bench press, `EZ Bar Close
Grip Bench Press` shares **zero** primary muscles with it while `Battle Rope
Power Slam to Burpee` shares one. A `shared >= 1` predicate would drop the good
substitute and keep the poor one. Muscle overlap is a tiebreak within a family
and never a gate, and the comment says so, because the temptation to promote it
is obvious and the data does not support it.

## Five tests that passed for the wrong reason

This is the fourth consecutive slice where mutation testing caught my own tests
lying, and this time it also took a reviewer to catch what mutation testing
could not.

- **The cap assertion held against an uncapped query.** No anchor's natural pool
  in the shared 60-row fixture reaches twelve, so `<= 12` proved nothing.
- **The inactive-exercise assertion held against a query with no `active`
  filter.** The catalog's retired rows sit in nobody's bucket.
- **A pain-flag ordering assertion agreed with the unprojected session**, so it
  passed against a projection that ignored `flag_pain` altogether. The fix was to
  assert an answer the base value does not already give.
- **An existing assertion that the snapshot names today's plan "and nothing
  more"** was passing only because the fixture user owns no equipment.
- **Two DOM assertions were vacuous in a way no mutation could reveal**, because
  the mutation would have to be to the test. The picker renders inside the
  exercise card, so asserting the card's text contains "Band Pull-up" was
  satisfied by a candidate _button's_ label the instant the picker opened. A
  reviewer found it by reading. The name has its own testid now, and a mutation
  that stops the name updating turns four tests red where it previously turned
  none.

The lesson I want to keep: mutation testing proves a test can fail when the
CODE is wrong. It says nothing about a test that asserts on the wrong element.
Those need a reader.

## Two dead-ends nobody would have found in a unit test

Keying the picker on the log's own exercise is the obvious reading. The shortlist
is computed per exercise the snapshot knows about, so after one queued
substitution `log.exerciseId` is something that is not an anchor until a drain
plus an online refresh. Offline, a second swap opened an empty picker — and
swapping back was impossible, because an exercise never lists substitutes for
itself. Both failures land in a gym with no signal, which is the only place the
feature exists to serve. Reading through the plan row fixes both, because the
projection deliberately keeps `plannedExerciseId`: the slot is stable even when
what is being performed in it is not.

## Two silent side effects of a user's own act

A pain flag outlives a substitution, and neither side clears it. Kept
deliberately — substituting is often the remedy FOR the pain, so staying
conservative in that slot is the safe reading — but pain felt doing back squats
is not an observation about the leg press that replaced it, so the card stopped
claiming it of the exercise being performed. An advisory pass argued for clearing
the flag instead, on the grounds that relabeling launders an observation; that
dissent is on record and the decision was the user's.

Recorded sets follow the swap, because the log keeps its set rows while its
exercise changes and previous performance is attributed by the log's exercise.
Three bench sets become the substitute's history and prefill it next session.
§17 says history is never silently modified, so the picker says how many sets it
will move rather than preventing a legitimate act.

## The stability I broke twice

`resetCatalog` deletes the catalog, and `planned_exercises` references
`exercises`, so six catalog-only suites failed their own setup whenever the
database still held a plan — an order dependence that reproduced exactly when a
catalog suite ran first. Fixed in `resetCatalog`, because the dependency belongs
to the operation rather than to any one suite, and verified by inserting a
referencing plan and watching seven failures become seven passes.

Then I caused a second one myself. A test seeding twenty-one catalog clones left
them behind, and a later suite collided on its own unique names — alternating
pass and fail across consecutive full runs. Deterministic, not a race, and the
fix was for the test to remove exactly what it created.

There was also an hour lost to a `cp` restore during mutation testing that
clobbered a finished change and its test, leaving a half-present state whose
symptoms I spent several runs misreading as a database problem. Backups named for
what they hold, and `git status` read before believing any diagnosis.

## What is still not done

Nothing offline has ever run on a phone, across slices A through D4.3. Deferred
three times now. An advisory pass put it plainly: D5's cold-start end-to-end test
will encode assumptions about Safari IndexedDB persistence, PWA cookie behaviour
and cold-start rendering that have never once been observed on hardware — so
writing it first means writing assertions against a simulation. Half a day, with
HTTPS through a tunnel, before D5 rather than after.
