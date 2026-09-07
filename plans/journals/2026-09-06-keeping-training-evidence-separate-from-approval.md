---
title: Keeping training evidence separate from approval
date: 2026-09-06
summary: "Immutable knowledge storage and reviewed-only retrieval, without publishing content or changing the planner."
---

# Keeping training evidence separate from approval

## What happened

Added source, card, version and citation storage in the existing database.
Candidate-only writers and bounded applicability/ranking are implemented;
there is no publication command or planner consumer. The development corpus
remains empty. Both local databases were backed up before migration.

## What failed

Integration exposed SQL array expansion and JSON-operator precedence errors.
Explicit parameter binding and parentheses fixed those. A size-budget fixture
needed enough text to test the documented minimum; product bounds stayed intact.

## Verification and boundary

1,582 unit/component tests and 511 integration tests passed, along with types,
lint and webpack/Serwist build. Review was local, not an independent agent pass.
Review metadata is an attestation, not verification of professional credentials.
Qualified evidence review, publication tooling and planner grounding remain next.
No real guidance was approved, no deployment or live model call occurred.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
