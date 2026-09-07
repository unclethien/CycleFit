# Extraction consistency and source-support hardening

## Outcome and authority

Continue [step B](../workout-planner-knowledge.md) after the
[v3 comparison](../../reports/test-260906-1229-qwen-schema-comparison.md).
User authorized automatic continuation with short milestone reports. Routine
research implementation/testing needs no repeated approval. No publication,
production changes, account edits, real workout data, commits or deployment.
Qualified review, source rights and E09 bilingual sign-off remain separate gates.

## Bounded work

1. **Consistent states:** new `consistent-state-v4` profile changes only the
   requested schema (and its generated prompt representation). Use the v3
   instruction text, model, source packets, sampling and budgets unchanged.
   Encode extracted → null abstentionReason/nonempty claim; abstained → nonempty
   reason/null claim/empty values. No answer key or forced case-specific answer.
   Reproduce the three recorded inconsistent states offline; then run at most
   the same 33 eligible requests (E09 excluded). No blind retries. Keep failures.
2. **Source support:** independently inspect saved candidate statements against
   packet evidence in a fresh model request, not the answer key. Require exact
   source quotes and complete coverage of the selected assertion list; local
   validation rejects fabricated quotes, unknown/duplicate/omitted assertions.
   A quote match proves text presence, not entailment. Never let this pass publish.
   First calibrate on two known-error responses and two clean controls, one run
   each, before deciding whether broader automated review is justified.

Scope: existing research runner/validator/tests plus new research-only schema,
verifier and artifacts. No app API, persistent database or dependency changes.
One inference at a time. Transport uncertainty stops network work for reconciliation;
known rejected output can be recorded before advancing to another distinct case.
Maximum this pass: one v4 screening extraction, up to 33 v5 extraction requests,
and 4 verifier calls. Do not silently launch unlimited tuning runs.

Screening outcome: E03/v4-1 obeyed the conditional schema but globally abstained
because one subquestion lacked support, despite extracting supported outcomes.
It failed the unchanged local disposition gate. Do not expand the failed v4
profile into 32 more calls. The next atomic revision, `partial-answer-v5`, keeps
the conditional schema and adds only a generic partial-question disposition rule.
Run one screening response; expand to the same 33 eligible runs only if it passes.
This is the last generation revision in this bounded pass; keep any new failure
and proceed to source-support calibration rather than tuning indefinitely.

## Verification and acceptance

- [x] Old v2/v3 input, prompt/schema hashes and raw responses remain unchanged
- [x] Three historical inconsistent states rejected by new generation schema
- [x] Retained live results recorded without weaker validation; five artifact gaps documented
- [x] Source quote/coverage checks tested, including negative cases
- [x] Known errors versus clean controls reported without claiming human approval
- [x] Milestone reports and active plan updated; all owned processes reconciled

Acceptance for each local harness: focused regression tests and lint pass.
Extraction-quality acceptance still requires every core output's existing rubric
and human gates; a higher structural pass count alone cannot satisfy it.
If verifier misses a known consequential error, keep it non-authoritative and
record the failure; do not enlarge the batch merely to manufacture a pass rate.

## Execution checkpoint

The v5 batch finished; 25/28 retained responses pass the unchanged local gate.
E03/v5-2, E11/v5-1 and E11/v5-3 globally abstained despite supported findings.
All 28 retained outputs obey the conditional schema, not the correct disposition.
Five early records were lost when a consumed tool-output chunk was truncated
before persistence: E01/v5-1–3 and E02/v5-1–2. They are explicitly recorded in
[the no-replay ledger](./pilot-attempts-without-artifacts.json), excluded from
verified success/latency counts, and not rerun. Subsequent output is saved before
being summarized. No full 33-response result may be claimed from this batch.

The four verifier requests finished. All passed quote and coverage checks, but
both known errors were missed and both comparison controls were unflagged.
This is a failed calibration, not approval. Prompt/schema hash remains frozen.
Sixteen offline test groups and scoped ESLint pass. Both harness sessions exited
normally; process reconciliation found no remaining inference runners.
No app, database, service settings or historical responses changed. See the
[final report](../../reports/test-260906-1337-qwen-hardening-calibration.md).

Calibration adjudication is reviewer-only, never model input: E04/v3-3 must
specifically flag the invented between-group supervision discrepancy in
`limitations`; E11/v3-3 must flag the count of three tempo positions mislabeled
as seconds in `values`. A generic warning elsewhere is not detection of either
target error. E05/v2-2 and E06/v3-1 are preliminary clean comparison controls,
not human-certified perfect responses. Inspect any flag against the packet;
do not call every caution a false positive or every matched quote entailment.
All four reviews also need complete field coverage and valid exact quotes.

## Next boundary

Continue safe implementation/evaluation work automatically within this contract.
Stop for missing human authority, external outage with ambiguous completion, or
the bounded calibration showing the proposed verifier is not reliable enough.

This pass reached the last boundary: the verifier missed both target errors.
No additional inference or automatic promotion follows. Independent adjudication
and a separately bounded revised verification design are the next prerequisite.
