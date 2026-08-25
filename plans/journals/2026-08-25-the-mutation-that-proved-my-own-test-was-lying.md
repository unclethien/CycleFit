---
title: The mutation that proved my own test was lying
date: 2026-08-25
summary: "Phase 3 offline client: Dexie store, durable op queue, sync engine"
---

# The mutation that proved my own test was lying

## What this was

The client half of the workout logger's offline story. A Dexie store, a durable
operation queue that accepts a mutation before any network call, and a sync
engine that drains it FIFO per session into the endpoint the previous session
built. Library only — no UI, so the logger and the Today badge are still ahead.

Ten commits. Unit and component tests went 174 to 269, integration 234 to 243,
e2e unchanged at 26 because there is nothing to click yet.

## The interesting part: two mutations that stayed green

Twenty-eight mutation proofs in the end, and the two that survived the first
pass were both more interesting than the twenty-six that died.

The first: I deleted the call that reclaims operations stranded mid-send, and the
whole suite stayed green. The reason was embarrassing in a specific way. I had
written a careful comment explaining that without the reclaim, §6's "skip
anything already sending" would step over a killed app's stranded row forever —
and then not implemented the skip. `drainGroup` sent `sending` rows like any
other. The comment described a bug the code did not have, protecting against a
rule the code did not follow, and the test I wrote for it passed for a reason
unrelated to the mechanism it named.

Fixing that properly — actually skipping `sending`, so the reclaim is what keeps
that rule from being a trap — then surfaced a third defect the mutations had not
reached. The status check read from a listing taken before the loop began. So the
guard I had just added was inert against anything that changed during a request,
which is exactly the window that matters: a request takes as long as a request,
and the queue stays writable throughout. Including when the user hits Discard.
Each row is now re-read immediately before it is sent, and a drain can no longer
resurrect work someone explicitly threw away.

The second survivor: I re-sorted the read that orders the drain's groups by the
device clock instead of by insert order. Green. I had written a clock-jump test —
but it asserted against Dexie's `orderBy` directly rather than through the
function the drain actually calls. The property was real, the assertion pointed
at the wrong thing, and only a mutation could tell the difference.

## The other embarrassment: the verification itself failed

The first full mutation run reported all twenty as "not applied". The perl
substitutions were fine; `grep -c` was reading my `/*MUT*/` marker as a regular
expression, where `/*` means zero-or-more slashes, and matching nothing. One `-F`
fixed it.

It failed in the safe direction — no false green — but the previous session hit
the same class of failure from the other side, where an edit silently did not
apply and the resulting green run read exactly like a surviving guard. Both
sessions now argue for the same discipline: confirm the mutation landed with a
literal-string count, and do not trust either colour until you have.

## Four places the spec was wrong to follow literally

Each is now recorded in `OFFLINE_SYNC.md` rather than left as a surprise.

The FIFO index cannot be `sessionId`, because a check-in belongs to no session
and IndexedDB does not index an absent key — keyed that way, a check-in would be
invisible to the drain and would never be sent at all. They share one group,
which also gives them the ordering they need, since a repeat for the same date
replaces the earlier one.

Timeouts and rate limits have to be retryable. §6 maps every 4xx to permanent
failure, which is right for what the appliers produce — a 404 or a 409 will not
resolve itself — but both of those mean "not now", and the endpoint is
deliberately unrated-limited precisely so a burst drain never meets a 429. The
day a limit appears in front of it, the literal rule would park real logged work
as unrecoverable.

The snapshot is refreshed wholesale rather than merged per operation kind. Every
id in a result was minted by the client, so a merge mostly reconstructs what the
phone already knows while risking a cache half from before the write and half
from after.

And the reclaim of stranded sends is table-wide, which means it also resets a row
a second tab has a request genuinely open for, and both then send it. I wrote a
comment claiming otherwise; the review caught it. It stays as it is, because the
alternatives are worse — an owner stamp is exactly what a killed app never gets
to clear, and a staleness timeout means guessing how long a request may take,
where guessing short strands the work the reclaim exists to rescue. The duplicate
is what the ledger is for, and there is now an integration test that lets the
server commit a write and then throws the reply away, to prove it.

## What the review gate was worth

Two agents, both told to work directly rather than fan out, after last session's
reviewer spawned five verifiers, got one back, and left seven of eight targets
unchecked. This time all eight were covered.

They independently found the same real defect: six drain attempts nobody awaits
were fired with a bare `void`, so a storage failure — a quota, a database closed
underneath the attempt — reached the top level as an unhandled rejection over
something the next trigger simply retries. The test suite's own teardown had been
working around that exact hazard, which should have told me sooner.

One of them called two test gaps cosmetic. A mutation disagreed about the first.
That is the useful shape of this: an agent can find the gap and still be wrong
about whether it matters, and the way to settle it is to break the code and see
what notices.

## What is still open

The precache question for `/workout/[sessionId]` is untouched — it is a dynamic
route, so it cannot be listed by URL the way `/today` was, and the offline cold
start of the logger is the phase's headline criterion. It lands with the UI.

Nothing here has been tested on an actual iPhone. `fake-indexeddb` proves the
queue's logic and nothing whatsoever about WebKit's storage eviction, which is
the risk the phase file parks on dogfooding for a reason.

Forty-two commits now sit unpushed, still unreviewed by anyone but me.
