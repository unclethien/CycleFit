# Training-knowledge storage and retrieval

## Accepted outcome

Implement the storage and retrieval foundation from C1–2/C4 of
[the existing plan](./workout-planner-knowledge.md). Store public-source metadata,
stable card identities and immutable versions; retrieval returns only reviewed,
applicable fitness content with exact provenance. An empty corpus cannot change
today's planner behavior. No corpus publication, approval UI/command, research
network calls, new model, embeddings, numeric training policies or planner wiring.

## Design review

- Four additive tables: sources, cards, card versions and version-source links.
  Sources own stable identity, URL/title/dates and reuse status; versions own
  bounded content/applicability JSON, review metadata and draft/approved/retired
  state. Links own source locators. No user workout/profile data.
- Draft inserts validate inputs, deduplicate sources and version content, and
  lock the stable card row for sequential version allocation. No approval writer
  is exposed in this slice. Database constraints require review identity/date/
  qualification/rationale for approved versions. One approved version per card.
- Immutable version content and citation links; corrections create versions.
  Source metadata is immutable except reuse/retraction state. Approved→retired
  is terminal. Database guards prevent mutation/deletion of provenance.
- Retrieval filters approval, source reuse/retraction, fitness scope, exact
  population/experience/goal and required/excluded context tags before ranking.
  Unknown context is not inferred. Rank deterministically by topic/lexical overlap,
  then stable card key/version; bounded result count and serialized character
  budget. Return IDs, versions, summaries, limitations and source locators.
  The initial read cap is 500 eligible versions; overflow returns an explicit
  empty capacity status rather than silently ranking a truncated corpus.
- No cache: retirement/retraction affects the next read. Empty/inapplicable
  corpus returns an explicit warning, not fabricated evidence. Current generator
  has no dependency on this service, including when tables are absent.

## Owners and checks

New owners: `src/lib/knowledge/knowledge-card.ts`,
`src/server/db/schema/training-knowledge.ts`,
`src/server/repositories/training-knowledge.ts`,
`src/server/services/planner-knowledge.ts`, focused unit/integration tests.
Use existing schema barrel, timestamp helpers and transaction conventions.

- [x] Schema/contracts and bounded pure applicability/ranking
- [x] Immutable storage, deduplication and safe reviewed-only reads
- [x] Backed-up additive migration and focused integration verification
- [x] Full tests, typecheck, lint, build and local code review
- [x] Docs, parent-plan reconciliation and report

Review method: local source/spec review; this session does not authorize agents.
Publication/reviewer authenticity and runtime prompt integration remain later work.

## Risks and rollback

Review metadata records an attestation; it does not verify professional credentials.
Direct database owners remain trusted operators. Reject malformed stored cards
and dangling/blocked source provenance rather than forwarding it to a prompt.
Back up local development/test databases before migration or test resets. No
production migration. Retain additive tables on rollback; no old planner code
uses them, and no deployed policy depends on them yet.

## Verification

Implemented and locally verified: 1,582 unit/component tests, 511 integration
tests, typecheck, lint and webpack/Serwist build passed. See
[the report](../reports/test-260906-1519-knowledge-infrastructure.md) for SQL
corrections, local review, backups and limitations. No independent-agent,
real-device, production or content-quality verification is claimed.
