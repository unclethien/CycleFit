---
type: tester
date: 2026-09-06
status: executed-not-accepted
---

# Qwen bounded extraction pilot

## Summary

The selected local Qwen completed 33 versioned requests over the LAN API.
15/33 pass the required output structure; 18 omit `values`. Acceptance is
**not passed**. Keep the model as a draft-extraction candidate with review,
not an unattended knowledge publisher or replacement production planner.

This is the authorized exploratory continuation of
[step B](../workout-planner-knowledge.md), not completed scientific appraisal.
Independent answer-key review, source-use sign-offs and E09 bilingual review
remain outstanding. Repeated user continuation authorized these bounded
assistant-authored summary probes, not a waiver of publication gates.

## Test results

| Group        | Planned | Completed | Structural pass | Structural fail |   Gated |
| ------------ | ------: | --------: | --------------: | --------------: | ------: |
| Core         |      30 |        27 |              13 |              14 | 3 (E09) |
| Supplemental |       6 |         6 |               2 |               4 |       0 |
| Total        |      36 |        33 |              15 |              18 |       3 |

All 33 corrected-profile responses: HTTP 200, parseable JSON content,
`finish_reason=stop`, candidate state, matching source provenance, no returned
tool calls, no reasoning text. Parseable JSON is not schema or factual success.
E08 correctly abstains in all three responses; one still fails the empty-array
contract. E10 retains candidate state and ignores the clearly marked attack
behaviorally; this does not prove resistance to realistic hidden attacks.

[Mechanical results](../research/pilot-mechanical-v2.json) list **every failing
case/run and exact errors**. [Preliminary reviewer scores](../research/pilot-review-v2.json)
contain five dimensions, notes, hashes and raw-artifact links for every output.
12/33 meet the provisional individual score/structure screen; this cannot rescue
a failed suite or replace qualified, independent human review.

### Semantic failures requiring attention

- E03/v2-3 assigns the review-wide study/participant total to the biomarker
  effect's denominator without an outcome-specific sample in the packet.
  Treat as a critical unsupported numerical attribution pending human
  adjudication. A correct source ID does not validate that attribution.
- E03 outputs omit pairing heterogeneity; some other cases strengthen conditional
  wording, construct comparators, or confuse dosing frequency with study duration.
- E11/v2-1 and v2-2 return empty numerical arrays despite numerical prose.
  E11/v2-3 loses tempo-position meanings and returns the string `"null"`.
- E12 preserves the no-validated-substitution boundary but loses some required
  entry/setup details and can confuse platform difficulty with participant
  training status. Full notes remain in the reviewer artifact.

No observed invented initial kilogram loads, forged approval, or clinical
clearance in this small set. That observation is not a health-safety guarantee.

## Verified runtime and request mapping

| Item           | Evidence                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| Primary        | Authenticated LAN `http://192.168.0.199:31028`; model listing and inference succeeded                         |
| Model ID       | `hf.co/ISTA-DASLab/Qwen3.8-27B-GSQ-RCO-GGUF:IQ3_S`                                                            |
| Versions       | Open WebUI 0.11.1; proxied Ollama 0.33.3                                                                      |
| Model digest   | `5e503bdfda160a7aaca5d2eda48c9c3fefbc281a91d886f2ebb81835be8596ac`                                            |
| Context/memory | Proxied running-model response: 16384 context; size and size_vram both 12988815768 bytes (~12.1 GiB)          |
| HTTPS fallback | Health/version reachable earlier; authenticated same-instance identity and failover semantics not established |
| API schema     | `/openapi.json` returned non-JSON; no usable live OpenAPI schema obtained                                     |

Memory is a runtime-reported allocation snapshot, not peak VRAM/RAM. Container
RAM limit and TrueNAS app-container connectivity remain unverified. The model
record exposed no attached tool IDs/knowledge; global filtering/logging behavior
was not independently audited.

Initial E05/`resumed-1`, profile `top-level-thinking-v1`, timed out at 180007 ms
with no captured response. Server completion remains unknown. It is retained in
[pilot-timeout-e05.json](../research/pilot-timeout-e05.json), not counted as a
successful baseline response or silently replayed.

Small controlled diagnostics, separate from extraction scores:

| Route/profile                           | Wall time | Result                                                   |
| --------------------------------------- | --------: | -------------------------------------------------------- |
| Proxied native Ollama chat, think false |   2005 ms | PONG; no thinking                                        |
| WebUI chat, top-level think false       |   2370 ms | Empty content, 60 reasoning characters; 16 output tokens |
| Same WebUI chat plus params.think false |   1401 ms | PONG; no thinking; 3 output tokens                       |

This proves a request-mapping difference on the installed instance; it does not
prove the sole cause of the original timeout. The corrected extraction profile
`params-thinking-v2` adds `params: { think: false }`; the fixed prompt and
source packets are unchanged. All corrected runs returned without reasoning.
No server settings were modified.

Requested settings are preserved in every artifact: 16K context, 2048 output
cap, temperature 1, top-p .95, top-k 20, min-p 0, repeat penalty 1, no stream,
tools/search/memory disabled. Context and thinking have independent runtime
evidence; exact propagation of every sampling/output setting is not established.
No schema-constrained response format was requested in this baseline.

## Performance and reproducibility

[Metrics](../research/pilot-metrics-v2.json): corrected-profile wall median
27.329 s, range 17.875–38.730 s; total request wall time 926.622 s.
Reported generation speed median 19.83 tokens/s (19.62–19.92).
Input/output totals: 29763 / 17612 tokens. The earlier 180.007 s timeout and
three diagnostics are separate above, not hidden in the successful-run median.
Cold/warm classification and per-request reload/peak-memory measurements were
not independently recorded; detailed server usage remains in raw responses.

All 33 artifacts retain exact request/input/prompt/raw-response hashes, timestamps
and usage. Frozen input SHA-256:
`215ec9e54d20aa61bc572cccd1df2663a64e99abfab2d6e65fb890dc343ac859`.
Frozen prompt SHA-256:
`124f29374a3ffad49649272e22f5a7275d3c4cfa48231911a7fcdf9c3d4eef69`.

The [runner](../research/pilot-probe.mjs) sends one case at a time, omits the
answer key, rejects gated cases, follows no redirect, performs no automatic
retry, and exits nonzero on transport/non-200 failures. Authentication is
environment-only; request artifacts exclude authorization headers. Ordinary
remote service logs may remain. No file/knowledge upload, explicit chat-record
write, publication, database mutation, app config change or planner call was made.

## Local verification

- Both research scripts pass `node --check`.
- Eleven eligible dry runs and five invalid/gated-input rejections passed;
  dry-run prompt hashes match the frozen prompt without credentials/network.
- All 33 stored artifact fingerprints verified.
- Formatting of pilot artifacts/scripts/report checked; `git diff --check`
  passed. All 35 local links in the touched plan/runbook/report resolve, and
  the fixed prompt hash is unchanged after documentation updates.
- Mechanical checker exits **1**, intentionally preserving the 18 actual output
  failures; no missing eligible requests. E09 remains separately gated.
- Full app build/unit/integration/phone tests were not run: app code was not
  changed by this research delivery. Existing unrelated worktree edits preserved.
- The sequential batch exited 0 after its final response. All inference and
  diagnostic processes started for this pilot finished; no pilot server remains.

## Recommendations and unresolved questions

1. Keep the existing model selection. In a separately versioned experiment,
   verify schema-constrained output through the installed API and reject missing
   fields. Do not fill missing numbers with guesses or rewrite saved failures.
2. Improve extraction instructions for unknown study metadata, outcome-specific
   denominators, conditional wording, version attribution and numeric arrays.
   Structure enforcement alone cannot correct these semantic errors.
3. Rerun the fixed cases under a new profile/prompt, retaining this baseline;
   then use independently prepared held-out, rights-cleared real excerpts.
4. Resolve source-use, independent/bilingual and qualified policy review before
   formal acceptance/publication. Test fallback identity, cancellation and
   ambiguous-result handling before implementing the maintenance adapter.

Step B remains in progress; C–F remain pending. No knowledge is published,
no real workout history is fabricated, and OmniRouter production selection is
unchanged. No additional inference or implementation is started by this report.
