---
title: Plan Kai coach and safe plan controls
date: 2026-09-07
summary: Phase 3 continuation planned; knowledge upload status verified from repo evidence.
---

# Plan Kai coach and safe plan controls

## Outcome

Created [AI Coach and plan controls](../260907-1605-ai-coach-and-plan-controls/plan.md)
with four pending packages: contracts/profile, deterministic controls, coach/proposals,
and interface/acceptance. Updated the whole-app roadmap and affected future assumptions.
This was planning only: no application edits, database mutations, uploads, commits or deployment.

## Verified state

Whole-app Phase 3 remains active. Phase 4 owns cycle reviews and allowed actions;
Phase 5 owns review-driven adaptation. Phases 6–7 remain post-MVP.
Recorded Open WebUI research sent bounded summaries, not file/knowledge uploads.
The exercise catalog was imported into CycleFit, not WebUI. User manual uploads were not checked.
Reviewed training-evidence publication and runtime grounding remain unfinished.

## Decisions and risks

Kai is configurable in Profile; Today/Plan expose workout conversation. Model output
is a validated proposal, never mutation authority. Reset retains the old plan until
replacement approval. Skip rotates the nearest future rest within the same cycle week,
preserving workout order, identity and cycle bounds. Known started workouts block controls;
unknown offline-device starts require explicit lossless reconciliation before release.
Independent adversarial review remains recommended before implementation.

## Verification and tooling

Both plan directories pass AgentKit format validation. All 68 local links across 11
new/changed plan files resolve; formatting and whitespace checks pass. No application
suite was run because runtime code did not change. Local consistency review only.
The first content patch failed on scaffold title casing and made no changes; corrected
against actual stubs. AgentKit index access initially failed under sandbox permissions;
escalated reindex/pin succeeded. No external task board is available; plan checklists
remain canonical. The optional set-active-plan hook script was not found; worktree
pin is available. Process inspection found a pre-existing Next dev process; this
planning task started none and stopped none. AgentWiki publish skipped.

## Next

Review data-integrity/offline failure cases adversarially, then implement package 1.
Do not mark phone/gym checks or knowledge-publication gates complete.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
