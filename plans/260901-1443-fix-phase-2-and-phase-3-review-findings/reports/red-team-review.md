# Red-Team Review

## Initial verdict

NO-GO on 2026-09-01 until three issues were incorporated:

1. History snapshot constraints needed nullable schema, compatible writers/read
   fallback, verification, then constraints—not schema-first `NOT NULL`.
2. User-source uniqueness needed a compatible serialized writer before source
   deduplication/index creation, plus explicit rollback order.
3. Accepted findings needed durable finding-to-test traceability.

## Resolution

- Phase 4 and Phase 6 now specify the staged history rollout and rollback.
- Phase 5 and Phase 6 now specify writer-first source serialization, maintenance
  deduplication/indexing, and index-first rollback.
- `accepted-review-findings.md` records all 18 findings and required proof.

## Unresolved questions

- Active-cycle start policy remains a pre-implementation validation question.
