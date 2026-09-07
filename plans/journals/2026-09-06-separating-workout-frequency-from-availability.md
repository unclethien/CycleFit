---
title: Separating workout frequency from availability
date: 2026-09-06
summary: "Added saved weekly frequency, protected existing cycles, and corrected new-generation default enforcement during review."
---

# Separating workout frequency from availability

## Context

Continued the accepted workout-planner plan with the bounded frequency slice. OmniRouter remains the planner; research-only local model and human knowledge gates are unchanged.

## What happened

The approved narrow filter exception made installed Next.js guides readable. Added nullable frequency through forms, profile persistence, generation and approval. Older clients preserve omitted fields. Code review exposed that the every-available-day default was only a prompt instruction; generation now resolves and validates it, without tightening legacy saved-draft approval.

## Verification

Unit/DOM, typecheck and lint passed. Local development and test databases were backed up before the additive migration. Webpack production and service-worker builds passed; normal Turbopack was blocked by an environment port-binding restriction. Final integration evidence belongs to the frequency verification report.

## Next steps

Structured groups, per-set targets and tempo remain separate planned work. Human-reviewed training knowledge is not published, and no deployment or commit was performed.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
