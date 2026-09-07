# Schema-constrained extraction comparison

## Accepted scope

Continuation of [step B](../workout-planner-knowledge.md), authorized by the user
after reviewing the [failed baseline](../reports/test-260906-1224-qwen-extraction-pilot.md).
Keep Qwen and the exact summary packets/key; change only the trusted extraction
prompt and schema-constrained response request. No new schedule examples needed.
No app/config/database changes, publication, file uploads or production calls.

## Frozen experiment

- Profile: `schema-grounded-v3`; outputs `pilot-eNN-v3-N.json`.
- Same 11 eligible cases, three runs each: 27 core + 6 supplemental. E09 remains
  gated pending bilingual review. Independent review/rights gates remain open.
- Same model, route, requested sampling/context/output cap as baseline; add
  `response_format` JSON schema and [general safeguards](./extraction-prompt-v3.md).
- Schema and local validation share [one contract](./pilot-output-contract.mjs).
  No coercion, repairing fields or answer-key inclusion. Preserve all failures.
- Prompt including generated schema SHA-256:
  `34dd5998552d3c66051e238837f811c6c9e9f2fc7dc402c464b85f229c6498a4`.
  Original input hash remains `215ec9e54d20aa61bc572cccd1df2663a64e99abfab2d6e65fb890dc343ac859`.
- Run one job at a time, 180-second ceiling. First full-schema response must
  pass structure before the remaining batch. Stop on uncertain transport
  completion; no blind retry, fallback replay or extra tuning runs. Reject bad
  outputs without accepting or repairing them; see the reviewed stop below.
- Recheck all baseline/candidate outputs with the same mechanical validator;
  semantic scoring remains separate against the unchanged rubric/key. Report
  core and supplemental denominators separately. Do not average away failures.

## Preflight evidence

The first network attempt was locally blocked with EPERM (13 ms). A subsequent
authorized network-enabled capability probe returned HTTP 200 in 14.800 s:
schema required `{"proof":"schema-9fd3"}`, while the user prompt requested plain
`PLAIN`. Output matched the schema; 24 input/21 output tokens, no reasoning.
This verifies small-schema behavior, not all JSON Schema features or fidelity.

Ollama documents JSON Schema through native `format` and compatible
`response_format`; WebUI documents its compatible chat route. Runtime testing
on the actual instance is retained as the deciding evidence:
[Ollama](https://docs.ollama.com/capabilities/structured-outputs),
[WebUI](https://docs.openwebui.com/reference/api-endpoints/).

Local regression checks use saved real baseline responses plus explicitly
malformed copies to prove rejection. These are harness tests, not fabricated
live results. Four test groups pass; the baseline still has 15/33 structure passes.

## Acceptance and remaining work

The first full response passed. At E03/v3-3, the batch stopped on a real
disposition/reason consistency failure; the response also dropped a material
uncertainty qualifier. This exposed a gap between property types and conditional
field semantics. The failed result is retained. After inspecting it, continued with
only E04–E08/E10–E12 (24 previously untested requests) under the identical frozen
profile. Transport errors remain fatal; known output rejection exits 2 and is
recorded as a failure while the evaluator may advance to the next distinct run.
This preserves the original 33-request bound and completes the comparison rather
than selecting only passing cases. No rejected response is retried or published.

- [x] Small live schema capability verified
- [x] New prompt frozen; local field/provenance/error/abstention checks pass
- [x] First full-schema response verified
- [x] All 33 candidate results preserved and compared; 30 mechanical passes, 3 failures
- [x] Semantic findings and [test/review report](../../reports/test-260906-1229-qwen-schema-comparison.md) recorded

Final result: every output includes all required fields, but three conflict on
extraction versus abstention. Remaining semantic errors prevent acceptance.
See [paired comparison](./pilot-comparison-v2-v3.json) and
[preliminary per-run review](./pilot-review-v3.json). All inference processes ended.

Passing this known summary set is not full-text capability or publication
approval. Human review and independent held-out, rights-cleared excerpts remain
necessary. No app integration or server reconfiguration belongs to this experiment.
