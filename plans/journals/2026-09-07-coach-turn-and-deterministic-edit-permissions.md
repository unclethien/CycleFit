---
title: Coach turn and deterministic edit permissions
date: 2026-09-07
summary: The coach conversation runs server-side with allowlisted context and offer-checked proposals; plan edits get a permission layer where no number comes from a model.
---

# Coach turn and deterministic edit permissions

## What happened

Implemented package 3's server side in five increments: the coach transport
policy, the gateway method with its schema, prompt and fake, the context
assembler with the conversation service and its routes, the deterministic edit
permission layer with its drafting and locked apply, then docs and plan
progress. Everything stays uncommitted.

The turn is claimed in the database before any model call, so a retry or a
second device finds it. Offers are computed by the plan controls' own read-only
previews plus the new permission layer, and a proposal that does not name an
available offer fails the turn without recording anything. An option id hashes
the whole target bundle along with the owner, cycle, revision, profile and a
fingerprint of the completed working sets it was read from, so a forged id names
nothing and a stale one stops resolving. Applying a prescribed bundle spends
that evidence key, which is what stops repeated asking from compounding the same
increase.

Two things surprised me. The consumed-evidence check had to live inside item
resolution rather than after it — filtering spent options out of the offers
first made approval report "the plan changed" instead of the true reason. And
the fixture's planned rows defaulted to the manual strategy, so the engine
correctly offered nothing until the seed named a strategy it drives.

Typecheck and lint are clean. Unit passed 1,267 cases across 83 files, DOM 551
across 57, and full database integration 716 across 42, including 15 new cases
for the edit path and 24 new unit cases for the permission layer and the
envelope.

## Boundaries and next work

No interface exists for the conversation or the proposal review, so none of this
is reachable by a user yet. Structural edits the requirements list — groups,
exercise order, frequency and availability through a validated replacement — are
still unimplemented. A process that dies mid-turn leaves the row pending until a
read expires it. The production bundle was not rerun, the authorized live smoke
test was not run, and no browser, phone, deployment or model call happened.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
