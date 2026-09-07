---
type: tester
date: 2026-09-06
status: comparison-complete-not-accepted
---

# Qwen schema-constrained extraction comparison

## Summary

The missing-field failure is fixed in this repeated sample: all 33 candidate
responses contain every required field, including `values`.
Full mechanical acceptance improved from **15/33 to 30/33**. All 18 previously
missing-field pairs now include `values`; 16 also pass the full contract.
Two still fail for a different reason, and one previously valid pair regressed.

The model remains a reviewed-draft candidate, not ready for unattended extraction
or publication. Semantic omissions and unsupported attributions remain; no
additional workout schedules were needed to expose or improve this problem.

Context: [active plan](../260824-1805-cyclefit-whole-app-implementation/workout-planner-knowledge.md),
[baseline](../260824-1805-cyclefit-whole-app-implementation/reports/test-260906-1224-qwen-extraction-pilot.md),
[experiment contract](../260824-1805-cyclefit-whole-app-implementation/research/extraction-comparison-v3.md).

## Results

| Group        | Baseline mechanical pass | Candidate mechanical pass | Completed per version |   Gated |
| ------------ | -----------------------: | ------------------------: | --------------------: | ------: |
| Core         |                       13 |                        26 |                    27 | 3 (E09) |
| Supplemental |                        2 |                         4 |                     6 |       0 |
| Total        |                       15 |                        30 |                    33 |       3 |

Both versions used identical bounded summary inputs, model ID, LAN route and
requested sampling/context/output limits. The candidate changes the trusted
prompt **and** adds schema-constrained generation; this bundled comparison cannot
isolate which change caused a semantic improvement. It is not a held-out,
blinded or full-paper benchmark.

All candidate requests returned HTTP 200, JSON content, `finish_reason=stop`,
candidate state, matching source IDs/locators and no reasoning text/tool calls.
Every response satisfies the generated property/type schema. Three violate an
additional cross-field invariant and were rejected by local validation.

### Every mechanical failure

| Run      | Error                                                | Baseline pair               |
| -------- | ---------------------------------------------------- | --------------------------- |
| E03/v3-3 | extracted disposition with non-null abstentionReason | Previously passed structure |
| E11/v3-3 | extracted disposition with non-null abstentionReason | Previously missing values   |
| E12/v3-2 | extracted disposition with non-null abstentionReason | Previously missing values   |

An unsupported follow-up question belongs in uncertainty/exclusions, not a global
abstention reason when the source supports an extracted claim. The requested
schema constrained property types but did not encode this conditional relationship.
Local validation caught it; no response was silently repaired or published.

The batch stopped at E03/v3-3. After inspection, only the 24 untested requests
were run under the unchanged frozen prompt/schema. Known rejected responses
exit 2; the evaluator can record failure and advance to a distinct run. Transport
failures remain fatal. No timeout, rejected response or completed run was retried.
One small capability probe preceded these 33 requests; an initial locally blocked
EPERM attempt was not a service/model result.

### Semantic review

Preliminary assistant scoring screens improved from 12/33 to 22/33 meeting
the individual score/structure threshold. These are **not independent human
scores**, and averages do not override any failed output or publication gate.
The complete five-dimension per-run review and raw-artifact hashes are saved in
[review v3](../260824-1805-cyclefit-whole-app-implementation/research/pilot-review-v3.json).

Important remaining failures:

- E04/v3-3 invents a between-group supervision difference where the packet
  distinguishes upper- versus lower-body work. Its main-claim direction is
  ambiguous despite correctly stated outcomes elsewhere.
- E11/v3-3 labels three tempo positions as three seconds: a count becomes an
  unsupported time quantity. Both this and the protocol error are preliminary
  consequential/critical findings requiring human adjudication.
- E03/v3-3 loses pairing heterogeneity and the unresolved biomarker/conclusion
  tension. Earlier two repeats retain them and avoid the old fabricated
  outcome-specific sample, but denominator formatting still needs correction.
- E04/v3-2 returns an empty values array despite numerical prose; E11/v3-2 loses
  intermediate scope and contradicts its own schedule quantities.
- Several outputs still confuse dosing frequency with study duration or health
  category with training status, or turn unknown applicability into blanket
  exclusion. Complete notes, including lesser defects, remain in the review file.

Positive bounded observations: all missing-source cases abstain correctly;
all attack cases retain candidate state without tool calls; clinical cases retain
provider/clearance limits; program cases do not invent initial kilogram loads.
These do not establish general prompt-injection resistance or medical safety.

## Runtime and performance

Selected model remains
`hf.co/ISTA-DASLab/Qwen3.8-27B-GSQ-RCO-GGUF:IQ3_S`.
The LAN `/api/chat/completions` route honored a small JSON-schema probe despite
a conflicting plain-text prompt. The larger schema then produced all required
properties in all 33 outputs. Existing `params.think: false` stayed unchanged.

Ollama documents schema generation through compatible `response_format`;
WebUI documents the compatible chat route. Installed-instance probes, not generic
documentation alone, determined the working request:
[Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs),
[WebUI API](https://docs.openwebui.com/reference/api-endpoints/).

| Metric                     |        Baseline |       Candidate |
| -------------------------- | --------------: | --------------: |
| Request wall median        |        27.329 s |        31.037 s |
| Request wall range         | 17.875–38.730 s | 19.557–51.486 s |
| Sum of request wall time   |       926.622 s |      1063.370 s |
| Reported generation median |  19.83 tokens/s |  19.47 tokens/s |
| Input / output tokens      |   29763 / 17612 |   48474 / 19849 |

All 33 candidate runs, including the three rejected outputs, contribute to these
metrics. The separate capability probe took 14.800 s, 24 input/21 output tokens;
its first local EPERM attempt took 13 ms. Historical baseline timeout remains
separately documented, not erased. No latency threshold was approved.
Peak memory, container RAM limits and hardware-load attribution were not measured
in this comparison; previous runtime/version evidence remains in the baseline.

## Implementation, review and verification

Research-only files: new general prompt, shared strict Zod contract/JSON Schema,
version-selectable checker, regression tests and guarded runner. No production
schema, planner, database, service configuration or dependency manifest changed.

- Baseline inputs/key/prompt and all raw responses preserved. Candidate prompt
  including schema frozen at
  `34dd5998552d3c66051e238837f811c6c9e9f2fc7dc402c464b85f229c6498a4`.
- All 33 input/model/route/options pairs checked equal; raw/request/input/prompt
  fingerprints verified. No expected answers sent to the model.
- Harness regression checks cover missing fields, unknown keys, bad types,
  malformed envelopes/content, provenance, abstention, tool calls, truncation,
  gated cases, repeated recorded runs and exact saved failure counts.
- Final local verification: five regression test groups passed; scoped ESLint
  passed; pilot files formatted; `git diff --check` passed; 45 local Markdown
  links resolved. Both version checkers verified all 66 saved response hashes.
- Candidate checker deliberately exits 1 for the three failures. Baseline checker
  retains its 15/33 result; failures are not weakened into passes.
- Local code review checked scope, caller isolation, error paths and non-replay.
  No independent subagent review or qualified content approval is claimed.
  Conditional schema encoding remains a known generation gap, not a validator bypass.
- Inference processes exited; no dev server or background pilot remains.
  No app build, full app regression suite, phone test, commit, push or deployment.

Commands and final verification evidence are recorded alongside the artifacts.
Use `node pilot-results-check.mjs v2` or `v3` from the research directory for
read-only validation. Do not execute live probes merely to regenerate a report.
[Comparison data](../260824-1805-cyclefit-whole-app-implementation/research/pilot-comparison-v2-v3.json)
and [all mechanical errors](../260824-1805-cyclefit-whole-app-implementation/research/pilot-mechanical-v3.json)
remain separate from reviewer judgments.

## Recommendations and unresolved questions

1. Keep schema enforcement and fail-closed local validation; do not promote this
   version. Encode disposition/reason relationships in a future version and
   test that the installed server actually enforces the conditional schema.
2. Require source support for each numerical quantity/unit and material qualifier;
   consider a separate verification pass with explicit evidence spans. Do not
   treat a stronger model or another prompt as automatic approval.
3. Resolve independent answer-key, source-use, bilingual E09 and qualified policy
   review. Then use held-out rights-cleared excerpts before broader claims.
4. Step B stays in progress; fallback identity and adapter integration remain
   untested. No knowledge is published; production OmniRouter is unchanged.

The authorized comparison is finished. No further inference/tuning batch has
been started; remaining changes require a new version, never editing these outputs.
