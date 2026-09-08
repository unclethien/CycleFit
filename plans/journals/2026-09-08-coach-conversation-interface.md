---
title: Coach conversation interface
date: 2026-09-08
summary: The coach route, conversation states, shared plan-change diffs and named entry points ship on test evidence; no browser, phone or live-model run.
---

# Coach conversation interface

## What happened

Built the user-facing half of the coach on top of package 3's server work. `/coach` is a Server Component shell that resolves the saved coach name and this deployment's AI switch and mounts the conversation inside the sync-engine provider, so a proposal is gated on the offline queue exactly like a manual control. The conversation shows the AI disclosure, the owned history, a pending reply with Stop, named failures with retries only where a retry is honest, question starters, and a delete that confirms first. The typed question survives a failure because the box is cleared only after a turn succeeds.

Two decisions were forced by real constraints rather than preference. The send response does not return the assistant row's id until the turn finishes, but the row is claimed in the database before the model is called — so the screen refetches the thread immediately after issuing the send and derives the pending row, and the id Stop needs, from that read. And the coach's failure reasons are the difference between offering a retry and lying about one, which `fetchJson` cannot carry because it drops `error.details`; the coach therefore has its own typed client.

The proposal review approves only through the recorded request the turn already wrote, refuses when the applied kind differs from the reviewed one, and offers no approval at all when a replay returns no preview. The before/after diff component is shared with the rest-day control, and every edit row is labelled by authority so a computed number never reads as one the user typed. Today learns the coach name from `/api/onboarding/status`, which it already reads, rather than extending the offline snapshot's cold-start contract.

Typecheck, lint and formatting are clean. Unit 1,267, DOM 575 (24 new), integration 716 plus 3 new status-route cases.

## Boundaries and next work

Nothing was committed, opened in a browser or run on a phone; the production bundle was not rebuilt and the authorized live smoke test was not run. A proposal is reviewable only in the session that produced it — a reload loses the preview. An offline cold start shows no coach entry until the status read answers. Structural edits (groups, exercise order, frequency or availability through a validated replacement) are still unimplemented, so the coach cannot propose them. Next: the acceptance-matrix browser journeys in production mode, then the structural edits and the synthetic live smoke.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
