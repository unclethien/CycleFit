---
title: "The rest is computed, never counted"
date: 2026-08-29
summary: "Slice D3: rest timer and Wake Lock; supersets forced three slices early, and three defects the tests caught first"
---

# The rest is computed, never counted

## What happened

Phase 3 slice D3 — the rest timer and Wake Lock — in four commits,
`14b1165`..`64daa1b`, plus the successor handoff in `e6339f6`.

The timer is arithmetic over two absolute instants and never a counter, because
iOS suspends intervals in a backgrounded page and a decremented counter comes
back from a screen lock having lost ticks while looking confident. The anchor is
the most recently completed set in the projected session, so it works offline and
survives a refresh.

## The scope that could not wait

An advisory pass claimed supersets were already reachable. Verified before
acting: `day-card.tsx` appends `kind: "superset"` groups, `cycle-editor.ts`
assigns `groupPosition` server-side, and D2 already made those sets completable.
So the timer would have served a full two-minute rest between A1 and A2 — not an
unimplemented feature but a wrong answer against workouts a user can create
today. The rule shipped here (~15 lines, seven tests); the superset UI stayed in
D4.

## Three defects, and where each came from

1. **The test found it, not a person.** `now` is captured at mount and redraws
   stop when a rest ends, so a held clock reading could predate the set starting
   the next rest — a 4:00 rest displayed 4:01. Caught only because the DOM test
   asserted a tolerance rather than an equality. Fixed by clamping elapsed at
   zero, which is the correct reading and not a papered-over clamp: on one
   device's clock, a reading earlier than the completion can only be a stale one.

2. **Both reviewers found it independently, from opposite directions.** The tick
   stopped at zero, which froze the clock reading, so the overrun sat at `+0:00`
   and the staleness that retires the bar never arrived. The cruel part: Wake
   Lock — this slice's other half — guarantees the screen stays on, so no
   visibility event ever came along to unstick it. The feature broke its own
   sibling.

3. **The code review found it.** Two concurrent Wake Lock requests both passed a
   guard checked only before the `await`, so the second grant orphaned the first.
   A bfcache restore fires `pageshow` and `visibilitychange` together, which is
   exactly that. The user's own "Screen may sleep" would then have released the
   lock the hook remembered while the forgotten one kept the screen lit.

## Decision

Every regression test was confirmed to FAIL against the unfixed code before being
kept, and the superset DOM test was confirmed non-vacuous by disabling the rule.
A test that passes against the bug it claims to catch is worse than no test,
because it is a claim nobody will re-examine.

Two review recommendations were declined with reasons recorded — filtering
anchors on `completedAt` alone, and rendering nothing once the rest hits zero.
The adviser conceded the first on review.

## Next steps

481 unit/dom tests (from 436) and 292 integration, all green; `/workout` still
static and precache unchanged.

The ±2 s screen-lock criterion is proved only in jsdom, by moving `Date.now`
three minutes without delivering a tick. Whether standalone iOS delivers
`visibilitychange` on unlock at all, and whether Wake Lock is granted in an
installed PWA, are iPhone-only questions. That test should probably happen
BEFORE D4 rather than after — the work timer will otherwise rest on the same
unverified assumption.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
