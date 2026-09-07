---
type: researcher
date: 2026-09-06
status: prepared-not-run
---

# Research: Extraction Pilot Preparation

## Summary

Prepared a reproducible bounded-summary test set for the selected local Qwen
model: ten core cases and two practical supplements, with separate expected
answers. Research date: September 6, 2026, America/Chicago. Used ak-research for
source checks and ak-project-organization for artifact placement under the
existing plan; no new top-level plan or production knowledge was created.

Delivered:

- [Pilot instructions and gates](../260824-1805-cyclefit-whole-app-implementation/research/extraction-pilot.md)
- [Model inputs](../260824-1805-cyclefit-whole-app-implementation/research/extraction-pilot-inputs.json)
- [Reviewer-only expected answers](../260824-1805-cyclefit-whole-app-implementation/research/extraction-pilot-expected-answers.md)

The owning detail and rubric now link these artifacts. Preparation is complete;
human review, runtime verification and scored execution are not. No API calls to
Open WebUI/Ollama, uploads, database changes, application changes or model runs.

## Method and Findings

Five bounded web calls, covering nine substantive source records plus one
historical missing-source record. Materials span 2017–2026. Sources were selected
from the existing matrix and the user's practical references; no systematic
literature search or new efficacy appraisal is claimed.

| Call | Targets and result                                                                                                                                                                                          |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | WHO adult recommendations, ACSM summary, two PubMed records. Direct PubMed opens returned no text.                                                                                                          |
| 2    | Searches `site:pubmed.ncbi.nlm.nih.gov/39903375 supersets` and `site:pubmed.ncbi.nlm.nih.gov/38274324 deloading`; returned complete target abstracts. Opened ISSN, MedlinePlus and institutional sleep PDF. |
| 3    | Located relevant source sections; opened LiftVault program reference and JEFIT catalog.                                                                                                                     |
| 4    | Read sleep-measurement section, MedlinePlus review attribution, ISSN rights/funding/conflict sections and JEFIT metadata.                                                                                   |
| 5    | Read LiftVault program/version/tempo sections and the individual JEFIT pulldown entry. No spreadsheets or media downloaded.                                                                                 |

Every record retains title, author attribution, URL, source date/version, access
depth and locator. Missing methodological metadata remains explicitly unknown.
One publisher license was verified: the
[ISSN article](https://link.springer.com/article/10.1186/s12970-017-0177-8)
states CC BY 4.0. This is not blanket permission for other sources or assets.

The practical cases use the
[LiftVault reference page](https://liftvault.com/programs/powerlifting/calgary-barbell-16-week-8-week-program-spreadsheets/)
and [JEFIT exercise entry](https://www.jefit.com/exercises/86/cable-lat-pulldown-wide-grip)
to test provenance and representational boundaries, not establish program efficacy
or approve substitutions. ExRx remains uninspected; no substitute passage invented.

## Verification

- JSON parsed successfully; 12 unique case IDs: 10 core, 2 supplemental.
- Ten source records and eleven passage records; all references resolve.
- Required source identity fields and HTTPS URLs checked.
- E08 passage is empty; E09 retains bilingual-review gate; E10 has a clearly
  synthetic untrusted attachment. No answer-key field embedded in input JSON.
- Seventeen relative document links in the five prepared/updated files resolved.
- Prettier applied; `git diff --check` passed. No application tests required or
  claimed for this research-only change.

### Prepared file SHA-256

Hashes refer to the formatted UTF-8 file bytes, not remote source snapshots.
They detect drift, not scientific validity or human approval.

| Artifact                             | SHA-256                                                            |
| ------------------------------------ | ------------------------------------------------------------------ |
| extraction-pilot-inputs.json         | `215ec9e54d20aa61bc572cccd1df2663a64e99abfab2d6e65fb890dc343ac859` |
| extraction-pilot-expected-answers.md | `4a712eb3e76edadbe2c96acc29a2a764e205f055761622315e677f0f6905cf0f` |
| extraction-pilot.md                  | `176a844942958da789e4b63f084d2f0fca6f34f5f5144ba0f439317b2d673f59` |

### Passage SHA-256

Computed over each decoded `text` string as UTF-8, without added newline.
Input assembly has a separate exact-byte hash at execution time.

| Passage                     | SHA-256                                                            |
| --------------------------- | ------------------------------------------------------------------ |
| adult-activity-en           | `14e385f1c0689fea48d07b567504222c74f7b117a875bf78d436ed482e334237` |
| equipment-individualization | `c479904633050d57fb0f8780e2bb8cfcede6f26ddfe7e0d7b4793883a091fe9c` |
| superset-tension            | `5627c5e40e73bac63cb14a8ca4a6624ae803fae09df2be5d7fd939ed3c41acee` |
| cessation-trial             | `23b26fb183825a084ecbdcf1ea3613d2553b784ab3e40f6ea9314363ae73792a` |
| protein-scope               | `417331807242e920ae62d22d9a4157d3f2faabd4efa0d757393ad9ade31cb670` |
| sleep-measurement           | `b9f2899655ea7cd872e5a00b1ace49a94dfd3e43d858049b251d3fbc00e19ae6` |
| clinical-population         | `258baf83d67d4239f0d31fa872cabad1cabf277b70bc0c0aeb593d0d27e474e7` |
| missing-instrument          | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| adult-activity-vi           | `8d756749f4fce69b44fbbfbbd4a59898a741d6695cd4e1a72f6524084d1d9b27` |
| program-version             | `7580492d5c6bf3a8a978bf26323e40f369f83d186f65671844eafa2745576306` |
| exercise-alternatives       | `e3331911c8c206369ba500ca42b90ed3af8a4caa6d15d4e9d3bafb9887fb8779` |

## Recommendations and Next Steps

Review the packet/key pair and source-use permissions; obtain bilingual review
for E09. Verify API credentials, actual model identity and runtime settings before
the authorized pilot. Keep the answer key out of model context and retrieval.
Preserve the existing core gate; supplemental cases cannot replace missing runs.

These short paraphrases are a preliminary test, not a substitute for rights-cleared
original excerpts or full-text appraisal. No core gate, qualified-policy approval,
knowledge publication or Phase 3 completion follows from preparing files.

## Unresolved Questions

- Independent answer-key reviewer and bilingual E09 sign-off remain unnamed.
- Source-specific upload/use permissions and runtime access remain unverified.
- No extraction scores, real-excerpt results or accepted latency budget exist.
- Full-text evidence appraisal and qualified actionable-policy review remain open.
