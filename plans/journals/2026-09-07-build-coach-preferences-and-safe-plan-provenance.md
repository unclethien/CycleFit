---
title: Build coach preferences and safe plan provenance
date: 2026-09-07
summary: Implemented and verified the coach foundation; conversation and active plan controls remain pending.
---

# Build coach preferences and safe plan provenance

## What happened

Executed the reviewed coach plan's first package with profile/UI, provenance,
private-storage, tester, independent review and project-sync responsibilities.
Coach preferences now persist with compatible defaults and legacy omission handling.
Cycle revisions retain immutable complete plans; offline starts preserve original
revision/date through materialization, IndexedDB refresh, replay and session storage.
Private conversation storage enforces ownership, request identity, bounded text,
deadlines, cancellation and deletion without giving AI a plan mutation path.

## Verification

Verified local development and test database dumps before applying additive
migrations 0015 and 0016. Full suites: 1,663 unit/DOM and 572 integration tests pass.
Lint, typecheck, schema consistency and independent reviews pass. Standard
Turbopack build failed on local CSS-worker port binding (EPERM), including an
escalated retry. Next webpack production build and Serwist build pass; no build
configuration was changed and the existing user dev server was left running.

## Next

Implement reset and same-week rest rotation with retained offline conflict recovery
and consistent active-plan snapshot reads, then bounded coach conversation and UI.
No live AI calls, Open WebUI uploads, production deployment or commit in this slice.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
