---
title: Plan preview and snapshot consistency checkpoint
date: 2026-09-07
summary: Read-only reset and rest-day previews with transaction-consistent workout snapshots; active controls remain gated.
---

# Plan preview and snapshot consistency checkpoint

## What happened

Committed the coach foundation as aee063f and 227abfd, without pushing. Started the accepted plan-controls package with pure same-week rotation previews, an authenticated read-only preview route, and repeatable-read workout snapshots. These changes remain uncommitted.

Independent review found no blocking defect in this checkpoint. Unit/component tests passed 1,705 cases; full database integration passed 619. Lint and typecheck passed. Webpack plus Serwist build passed; the previously observed default Turbopack worker-bind permission failure was not rerun or resolved here. Serializing queries on the snapshot transaction removes concurrent use of one database connection.

## Boundaries and next work

No active plan changes, replacement approval, recovery or new buttons are enabled. Next implement explicit late-device recovery and locked, idempotent apply/replacement before exposing controls. Replacement approval must bind the full planner context, including effort scale and novelty preference. No deployment, live model calls, knowledge uploads, or phone validation performed.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
