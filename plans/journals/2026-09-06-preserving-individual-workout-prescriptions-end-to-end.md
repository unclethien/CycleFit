---
title: Preserving individual workout prescriptions end to end
date: 2026-09-06
summary: "Versioned per-set targets, compatible draft writes, and offline logger instructions."
---

# Preserving individual workout prescriptions end to end

## What happened

Added individual reps or seconds, warm-up roles and tempo to the plan contract,
editor, nullable JSONB storage, snapshot and logger. Generated schema v2 also
carries groups; the reader keeps legacy v1 compatibility. Local databases were
backed up before the additive migration. No active workouts were rewritten.

## Decision

Old-client omission preserves stored instructions; explicit null clears them.
Nonuniform targets use manual progression instead of flattening a sequence.
Recorded measurements remain authoritative. Review found oversized and stale
computed durations; draft saves now derive and validate estimates atomically.

## Next

Finish final regression verification and the checkpoint report. Knowledge
publication still requires qualified review; OmniRouter remains the planner.
No deployment, live model calls, or real-device testing were performed.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
