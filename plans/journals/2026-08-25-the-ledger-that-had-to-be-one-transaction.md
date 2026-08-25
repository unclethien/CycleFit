---
title: The ledger that had to be one transaction
date: 2026-08-25
summary: "Phase 3 backend slice: schema, idempotent op ledger, appliers, snapshot, sweep"
---

# The ledger that had to be one transaction

## What this was

The backend half of the workout logger. Schema for workout logging, an
idempotent operation ledger, ten operation appliers, previous performance, the
offline snapshot, and a ninety-day ledger sweep. No UI. Eight commits, plus one
fix after review and one repository-wide reformat.

Unit and component tests went 159 to 174, integration 125 to 234, e2e 23 to 26.

## The interesting part: the contract as written was racy

`OFFLINE_SYNC.md` §7 sketches the idempotent handler as two statements. Insert
the ledger row with `ON CONFLICT DO NOTHING`; if nothing was inserted, read the
prior row and return its stored result.

Read literally that leaves a window. A replay arriving while the first request
is still applying finds a row whose `result` is still null, and returns null as
though null were the answer. The client treats a 2xx as confirmation, deletes
the operation from its queue, and a set the user logged is gone — with the
ledger insisting it was applied.

Doing the claim, the apply and the result write in one transaction closes it.
The duplicate's insert blocks on the primary key until the first transaction
commits, then reads the committed result under a fresh statement snapshot. If
the first aborts instead, the row is gone and the duplicate applies normally.

What I did not want was to _assert_ that and move on, because the assertion is
about Postgres, not about my code. So the test holds a claim open on its own
connection, fires the second delivery, and asserts it has not settled after
300ms — then commits and checks the answer is the committed result, or rolls
back and checks the delivery applies instead. That test is the only reason I
believe the design decision, as opposed to finding it plausible.

A consequence I did not see until writing the rejection path: a rejected
operation must leave NO ledger row. A 4xx parks the operation as permanently
failed, and the only route back is a manual retry of the same operation id. If
the claim survived the rejection, that retry would read back a claimed row with
an empty result and answer 200 with nothing in it. The throw that rolls the
transaction back is doing real work.

## What the review gate actually caught

Two subagent passes. The picture was not flattering to either.

The `tester` raised seven findings, every one marked INFERRED. Three claimed
that tests would survive removal of the mechanism they cover — and I had already
mutation-proved all three going red, so they were simply wrong. One was refuted
by the type system. Two I declined, because the drain is FIFO per session and a
single client never issues those operations concurrently. Two were right and I
fixed them: there was no HTTP-level test of either handler, and the
`Promise.all` race proved no-duplication but not the blocking property.

That first one mattered more than it looks. Two of the acceptance criteria are
about status codes — another user's entity is a 404, a second active session is a
409 — and I had only proven the service returns the right _reason_. The mapping
from reason to HTTP status was untested. Inverting it turns two tests red now.

The first `code-reviewer` pass spawned five verifier subagents, got one back,
and stalled without writing anything. Seven of its eight adversarial targets
were never checked. I closed them myself rather than delegating again.

The second pass, told explicitly not to fan out, found the one real defect in
the slice: the snapshot handed `user_profiles.timezone` straight to
`Intl.DateTimeFormat`, which throws `RangeError` on a zone it does not
recognise. The column is plain unconstrained text and `DEFAULT_TIMEZONE` is
validated only as non-empty, so either can hold a bad value — and this endpoint
is the whole offline cache. One typo in a profile and the user cannot load a
workout on the one screen designed to work without a network. Nothing writes
that column yet, so it was latent; onboarding is what would have armed it.

## What I want to remember

**A mutation that did not apply looks exactly like a guard that survived.** My
first attempt at dropping the two partial unique indexes used a shell variable
holding a whole `docker exec ... psql` command. zsh reported command-not-found
on each line and the suite ran green — which reads identically to "the index is
not load-bearing". Only the error text gave it away. Every proof after that
printed a count before I believed the result, and one of nine was caught this
way. The previous session recorded the same lesson; I hit it anyway, in the
first ten minutes.

**A subagent finding is a claim.** Six of seven from the tester were wrong or
declined, and three were refuted by evidence I already had. But the one real
defect in this slice came from a subagent too, and I would not have found it —
I wrote that line and read it several times without seeing that `Intl` throws
rather than degrades. Both halves are true at once: verify everything, and keep
asking.

**A reviewer that fans out can produce less than one that does not.** The pass
that spawned five verifiers wrote no report. The pass told to work directly
checked all seven targets and found the bug. More parallelism bought nothing
here; it just added places to stall.

**Be careful with a broad formatter.** I ran `prettier --write` over a glob to
tidy my own files and reformatted 35 pre-existing ones, burying the slice in
noise. Reverting was easy; not noticing would not have been. It did surface
something real, though — 90 files failed the repository's own prettier config
because `printWidth` is 88 and everything was wrapped at 80, and `format:check`
was not in the verify gate. Fixed as its own commit, and the gate caught its
first violation minutes later: the reviewer's own report file.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
