---
title: Workout recovery and a green integration gate
date: 2026-09-07
summary: Explicit owner-approved recovery for late offline starts, plus a clock-skew test fixture defect traced and fixed to close the integration gate.
---

# Workout recovery and a green integration gate

## What happened

Built explicit recovery for a workout that a disconnected device started against a
plan that has since moved. Recovery is authenticated and online, bound to the
failed operation and its payload hash, the owned original cycle and day, and an
immutable revision snapshot. When provenance is ambiguous the owner picks the
original schedule from preserved candidates rather than the server guessing from
today's plan. The original session and set identities survive, the queued group
drains unchanged through the existing ledger, and a finished recovered workout is
shown completed at its moved date instead of being offered a second time. Nothing
is relabelled with current values and no queued operation is discarded.

Independent review during this work caught a sheet-dismissal race and a database
trigger label error, both corrected.

## The integration failure was a fixture, not a regression

The previous session left seven `training-knowledge` integration failures, all
reporting `Knowledge review cannot be future-dated`, which blocked any honest
claim of a green gate. The file passed in isolation and the full suite passed on
rerun, so the first read was a flake.

The actual cause is a clock dependency. The test-only approval helper stamped its
review timestamp from the test process, while both the approval guard and the
retrieval filter compare that column against the database clock. A host clock
even milliseconds ahead of the database container therefore made a just-now
attestation read as future-dated, which both refused the approval and hid cards
that were already approved — which is why seven tests failed rather than only the
one that asserts the guard. Docker's virtual machine clock drifting behind the
host after sleep produces exactly this skew, and it resolves itself once the VM
resyncs, which is why the failure looked intermittent.

Stamping the fixture from the database clock removes the dependence on host and
container clock agreement. The guard itself was not touched: the same test still
asserts that a review one day in the future is rejected. Confirmed by deliberately
stamping the fixture two seconds ahead, which reproduced exactly seven failures
with the same message, then confirmed green after the fix. Production never had
this fragility, because it records a reviewer's own attested past timestamp rather
than a boundary-tight current time.

Worth remembering: a test that compares a host timestamp against a database clock
is a flake waiting for the machine to sleep.

## Verification and boundaries

Full integration passed 38 files and 654 tests. Unit and DOM passed 133 files and
1,734 tests. Lint and typecheck were clean.

Reset and rest-day apply, the replacement approval workflow and their user-facing
controls remain unimplemented and gated. Metadata-free historical snapshots,
missing or incompatible original identities and completed current cycles remain
unrecoverable by design, because relabelling them with today's catalog would
change what past workouts meant. No deployment, migration, production database
write, browser, phone or live model verification was performed, and the default
Turbopack limitation was not retested.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
