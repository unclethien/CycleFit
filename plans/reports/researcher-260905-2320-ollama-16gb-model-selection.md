---
type: researcher
date: 2026-09-05
status: recommendation-pending-local-benchmark
---

# Research: Ollama model selection for RTX 5060 Ti 16 GB

Researched: 2026-09-05, finalized 23:35 CDT. Scope: self-hosted inference for
CycleFit knowledge extraction, research assistance and a possible future local
planner. No model downloads, remote configuration or hardware benchmarks run.

## Executive summary

Update 23:42 CDT: the Hugging Face follow-up below expands this initial
Ollama-library-only shortlist with a plausible 27B candidate. Read the addendum
before selecting downloads; the 18 GB warning is package-specific.

First model to test: **`gemma4:12b-it-qat`**. Compare against
**`qwen3.5:9b`** before choosing a default. This is a practical shortlist based
on catalog availability, capabilities and memory headroom, not proof that Gemma
wins on this GPU or on fitness tasks. Keep OmniRouter as the production planner
until a local candidate passes the existing validation and evaluation gates.

The official Qwen3.8 catalog currently lists 27B variants, not an 8B model.
The user's reported “Qwen3.8 8B” needs identification from the installed model
tag and metadata; it could be a custom alias. Do not replace it blindly.
[Ollama Qwen3.8 tags](https://ollama.com/library/qwen3.8/tags).

## Method and evidence limits

Five bounded web-research calls; sources were Ollama's current library/model
pages and runtime documentation, plus Google DeepMind's Gemma page. Catalog
snapshot: September 5, 2026. Search focus: current small local models, exact
quantized tags, size, context, multimodal/structured-output capabilities and
NVIDIA support. Inspected the newest catalog as well as established families.

No independent, comparable RTX 5060 Ti throughput/quality benchmark established.
Family benchmark tables cannot establish the quality of an omitted small
variant: Gemma's published comparison table omits 12B, and the Qwen3.5 page's
large-model scores are not 9B scores. Parameter count alone does not rank quality.
[Gemma family evidence](https://deepmind.google/models/gemma/gemma-4/),
[Qwen3.5 model page](https://ollama.com/library/qwen3.5:9b).

## Comparative findings

Sizes below are **catalog download sizes, not measured peak VRAM**. Fit labels
are estimates requiring verification with actual context, runtime and GPU load.

| Candidate                                                           | Download / quantization | Recommendation and trade-off                                                                                                                           |
| ------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`gemma4:12b-it-qat`](https://ollama.com/library/gemma4:12b-it-qat) | 7.2 GB / Q4_0           | First general-purpose candidate; text/image inputs and useful room for runtime/context. Exact QAT tag avoids ambiguous family defaults.                |
| [`qwen3.5:9b`](https://ollama.com/library/qwen3.5:9b)               | 6.6 GB / Q4_K_M         | Main comparison candidate; text/image model. Evaluate English/Vietnamese extraction and constraint following directly.                                 |
| [`granite4.2:8b`](https://ollama.com/library/granite4.2:8b)         | 5.3 GB / Q4_K_M         | Optional extraction-focused challenger; family explicitly supports RAG, tools and structured JSON. No evidence here that it outperforms the first two. |
| [`gpt-oss:20b`](https://ollama.com/library/gpt-oss:20b)             | 14 GB / MXFP4           | Optional text-reasoning challenger; much tighter memory margin. “Runs with 16 GB memory” is not a guarantee of full GPU residency at long context.     |
| [`ornith-1.5:9b`](https://ollama.com/library/ornith-1.5:9b)         | 6.6 GB / Q4_K_M         | Additional newer vision-capable candidate; not needed in the first two-model pilot. Task-specific advantage remains unverified.                        |

Avoid prioritizing `qwen3.8:27b` at 18 GB or Gemma 26B QAT at 16 GB for a
comfortable full-GPU 16 GB deployment. They leave insufficient or negligible
space before runtime/context allocations. CPU offload may permit execution,
but would require a separate latency evaluation.
[Qwen tags](https://ollama.com/library/qwen3.8/tags),
[Gemma tags](https://ollama.com/library/gemma4/tags).

Do not confuse active parameters with resident weights: the experimental
Qwen3.8 Flash Next advertises 6B active but 125B total, and its displayed MLX
package is 105 GB. That is not a 6B-sized NVIDIA deployment.
[Ollama preview listing](https://ollama.com/library/qwen3.8-flash-next).

## Runtime and deployment recommendations

Ollama explicitly lists RTX 5060 Ti hardware support. Actual TrueNAS GPU
passthrough, driver/runtime compatibility and container access remain untested.
[Ollama hardware support](https://docs.ollama.com/gpu).

Start the extraction pilot at **8K context and one request at a time**, using
bounded source chunks. This is a proposed operating point, not a benchmarked
limit. Increase to 16K only after measuring quality, memory and latency. The
runtime docs currently default cards below 24 GiB to 4K; larger contexts consume
more memory. Use `ollama ps` to inspect allocated context and GPU/CPU split.
Advertised 256K capacity does not establish feasible context on this card.
[Ollama context documentation](https://docs.ollama.com/context-length).

Use the existing Open WebUI for interactive comparisons. Its primary address
`http://192.168.0.199:31028` and fallback `https://openwebui.thienng.dev` are
WebUI addresses, not a verified Ollama-native API endpoint. Keep credentials
server-side and LAN HTTP limited to a trusted network. Do not expose an
unauthenticated inference API publicly. Source documents are untrusted input;
extraction gets no execution privileges or automatic publication authority.

## Proposed pilot

On the machine/container with access to the intended Ollama instance, identify
the current baseline first. These commands are suggestions, not executed work:

```sh
ollama list
ollama show EXACT_INSTALLED_MODEL_TAG
```

After choosing to download, pull explicit variants and test sequentially:

```sh
ollama pull gemma4:12b-it-qat
ollama pull qwen3.5:9b
```

1. Use 10 fixed, source-backed extraction cases, including English and
   Vietnamese, conflicting findings, missing evidence and applicability limits.
   Run each candidate three times with matching prompt, context and output caps.
2. Require structured fields for claim, source ID, supporting passage,
   population, limitations and uncertainty. Check against human-prepared answers;
   a valid JSON object is not sufficient evidence of correctness.
3. Record schema validity, unsupported claims, source accuracy, missed caveats,
   wall time, output throughput, peak VRAM and `ollama ps` residency. Record exact
   model digest, Ollama version and inference settings for reproducibility.
4. Reject a research default that fabricates citations or loses consequential
   applicability limits. Human review remains mandatory for publication.
5. Choose the best measured quality/latency balance. If both fail, retain a
   stronger remote model for extraction; do not weaken the correctness rubric.

Workout generation is a separate promotion decision. Test frequency, equipment,
time, first-session unknown loads and all existing safety/approval gates through
the planned evaluation in
[the Phase 3 continuation](../260824-1805-cyclefit-whole-app-implementation/workout-planner-knowledge.md).
This research does not change that plan's production provider or mark its pilot
complete. A model supplies neither independently verified health expertise nor
fresh research merely by being installed; it needs reviewed source material.

## Hugging Face follow-up — 2026-09-05 23:42 CDT

Three additional web-research calls in a separate user-requested pass. Inspected
the supplied publisher card and file tree, Unsloth's alternative builds, Hugging
Face integration documentation and Ollama runtime documentation. No download or
live inference test. This is an extension of the shortlist, not a provider change.

### New evidence

ISTA-DASLab publishes mixed-precision GSQ-RCO quantizations and claims standard
Ollama compatibility. Its IQ3_S result matches BF16 on two reported benchmarks
and is close on a third. That is publisher-reported evidence, not independently
reproduced here; “task-lossless” does not mean lossless on arbitrary tasks.
[Publisher model card](https://huggingface.co/ISTA-DASLab/Qwen3.8-27B-GSQ-RCO-GGUF).

| Build                 | File size | Proposed role                                       |
| --------------------- | --------- | --------------------------------------------------- |
| ISTA IQ3_S, non-MTP   | 11.8 GB   | First quality-focused 27B pilot                     |
| ISTA IQ3_XXS, non-MTP | 10.1 GB   | Alternative when more memory margin is needed       |
| ISTA IQ2_S, non-MTP   | 9.26 GB   | Smaller candidate, not the first quality comparison |
| ISTA IQ2_XS, non-MTP  | 8.42 GB   | Most compressed option in this release              |

File sizes verified from the
[actual repository tree](https://huggingface.co/ISTA-DASLab/Qwen3.8-27B-GSQ-RCO-GGUF/tree/main).
Its separate vision projector is 931 MB; do not assume image support is wired
correctly by a text GGUF import. MTP variants also exist; their acceleration in
the user's installed Ollama version is not verified. Start with non-MTP/text.

An alternative quantization of the same base is
[Unsloth Qwen3.8-27B GGUF](https://huggingface.co/unsloth/Qwen3.8-27B-GGUF):
UD-IQ3_S is 12 GB, UD-IQ3_XXS 10.9 GB and UD-Q3_K_XL 13.1 GB. Use it as an
optional same-base control if ISTA results justify further testing, not another
mandatory large download. Different quantizers' similar labels do not prove
equal quality or speed.

### Integration and decision

Hugging Face documents direct Ollama loading from Hub repos, selection by
quantization tag or full filename, and automatic template selection. The Ollama
filter is useful discovery, not a GPU-fit or task-quality certification. Verify
actual loading, template behavior and required features on the installed version.
[Hugging Face Ollama integration](https://huggingface.co/docs/hub/en/ollama).

Suggested explicit non-MTP selection, **not executed**:

```sh
ollama run hf.co/ISTA-DASLab/Qwen3.8-27B-GSQ-RCO-GGUF:Qwen3.8-27B-GSQ-RCO-IQ3_S.gguf
```

The 11.8 GB file makes full-GPU use plausible, not guaranteed. Start at 4K–8K
context and one request; measure free VRAM, allocated context and residency via
`ollama ps`. Switch to the smaller build or context if it offloads or fails.
Runtime buffers, context and other GPU users need memory beyond the file.
[Ollama context guidance](https://docs.ollama.com/context-length).

Revised pilot: compare ISTA IQ3_S against Gemma 12B QAT and the installed Qwen
baseline using the source-grounded extraction rubric above. Do not infer that
27B wins from parameter count or publisher benchmark averages. Pin repository
revision/file hash in results, verify license/provenance, and keep remote
planning and human publication approval unchanged. No arbitrary repository
scripts or custom code are required for this proposed GGUF loading path.

## Next steps and unresolved questions

- Obtain `ollama list` and metadata for the currently described “Qwen3.8 8B”.
- Confirm Ollama version, available system RAM, free VRAM and other GPU workloads.
- Run the revised pilot on the actual host; choose a default from results.
- Confirm the ISTA file loads with correct chat/tool behavior in the installed
  Ollama version; verify vision separately if needed.
- Direct Ollama API address, installed tags, real throughput and practical
  context limits remain unverified.
