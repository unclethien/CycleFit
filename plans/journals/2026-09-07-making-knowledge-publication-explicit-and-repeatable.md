---
title: Making knowledge publication explicit and repeatable
date: 2026-09-07
summary: Added a read-only-first publication CLI with atomic review gates and verified legacy candidate compatibility.
---

# Making knowledge publication explicit and repeatable

## What happened

Implemented the accepted Phase 3 maintenance publication command with AgentKit's implementation, test and code-review workflow. Default preview is a database read-only transaction; actual publication requires explicit review/reuse decisions and backup acknowledgement. No real corpus, model or workout-generation changes were made.

Independent review found uppercase UUID spelling in older candidate fingerprints could allocate duplicate versions. Exact content/citation fallback now reuses those candidates without rewriting their hashes. Added concurrency and timeout tests. Final verification passed 1,600 unit/UI tests, 525 integration tests, lint, typecheck and webpack/Serwist build.

## Decision

Keep research candidates separate from approved guidance. The command records attestations but does not establish scientific validity, authenticate reviewers or perform backups. Only the backed-up isolated test database received synthetic writes. No commit or push.

## Next steps

Obtain qualified appraisal and source-reuse decisions before any real publication. Phase 3's real corpus, baseline policies, runtime grounding and device checks remain open. See plans/reports/test-260907-1530-knowledge-publication.md and docs/training-knowledge-publication.md for evidence and operation.

AgentWiki publish skipped; no social publishing.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
