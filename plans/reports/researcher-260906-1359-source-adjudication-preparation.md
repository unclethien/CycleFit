---
type: researcher
date: 2026-09-06
status: assistant-source-check-complete-human-review-pending
---

# Source-backed preparation for independent review

## Summary

Checked the four calibration examples against accessible source material, not
another local-model judgment. Both consequential error findings remain supported.
The two comparison controls are not certified error-free. This is an assistant
source check by the same controller that evaluated the pilot, **not independent
human adjudication**, clinical approval, or a new benchmark.

The [review request](../260824-1805-cyclefit-whole-app-implementation/research/independent-review-request-v1.md)
is ready for a named reviewer. It separates original-packet fidelity, newly
retrieved source evidence, and later policy/publication approval. No reviewer has
been contacted, appointed, or signed off.

## Method and access

Checked 2026-09-06, approximately 19:00–19:03 UTC. Four web research calls;
targeted original titles, supervision protocol and sleep-measurement terminology.
Four works: a 2024 trial, a program-reference page updated August 2026, a 2017
position stand, and a consensus published online in 2020/issue 2021. Historical
source fidelity is the question; this is not a search for latest training advice.

- PeerJ HTML returned 403; PMC displayed a browser challenge; the Solent PDF
  failed to open. PubMed's abstract and conflicts were readable. Search-indexed
  methods excerpts are leads, not a completed full-text appraisal.
- LiftVault introduction, summary, revision notes and tempo FAQ were readable.
  Original program sheets and videos were not opened. This page is first-hand
  evidence for its own notation/documentation, not a primary efficacy study.
- Springer position statements and rights notice were readable; no full review
  of the paper's underlying evidence or all conflicts was performed.
- The previous UTS sleep PDF URL failed. An author-associated LJMU repository
  copy was readable. Checked physical page 2, measurement subsection; did not
  appraise the whole article, tables or supplements. Same DOI, but byte identity
  with the old UTS copy is not established. Original packet remains unchanged.

## Findings for adjudication

### Trial: E04/v3-3

The candidate says unsupervised upper-body work introduced a difference between
groups. The abstract instead describes body-region-specific supervision and
compares a mid-program resistance-training pause with continuous training.
It does not establish a between-group supervision discrepancy. Continuous
training had greater strength improvement; the candidate's main sentence also
has ambiguous outcome direction and should be rewritten before any reuse.
This does not settle every form of deloading. Source: [Coleman et al., Abstract,
Methods and Results](https://pubmed.ncbi.nlm.nih.gov/38274324/).

Proposed finding: reject the unsupported group attribution. Keep broader bias
appraisal separate; absence of this particular discrepancy does not prove an
unbiased study. The prior verifier's matching metadata quotes cannot support it.

### Program notation: E11/v3-3

The candidate's numeric object combines value `3`, unit `seconds`, and a label
counting tempo components. The FAQ defines separate descent, pause and ascent
times; it does not prescribe a three-second tempo. Proposed correction: count
three components, with each component expressed in seconds when actual values
are available. Do not invent component durations or initial loads. The reference
also identifies intermediate scope and distinguishes flexible revised estimates
from fixed RPE equivalence. Source: [LiftVault, summary/revision notes and tempo
FAQ](https://liftvault.com/programs/powerlifting/calgary-barbell-16-week-8-week-program-spreadsheets/).

### Comparison controls: E05/v2-2 and E06/v3-1

The protein candidate's main range, healthy/exercising scope and whole-food
option align with position statements 2 and 8. No comparable consequential error
was found in those selected claims. This does not certify all metadata, current
guidance or renal-disease safety. Source: [Jäger et al., position
statement](https://link.springer.com/article/10.1186/s12970-017-0177-8).

The sleep candidate retains validation/suitability, self-report bias and bounded
use. It changes conditional inexpensive wording into an unqualified assertion;
the reviewer should adjudicate that minor strengthening rather than assume a
perfect control. Individual diagnosis or a load-adjustment formula does not
follow from this measurement passage. Source: [Walsh et al., physical page 2,
sleep diaries/questionnaires and summary](https://researchonline.ljmu.ac.uk/id/eprint/16297/1/Walsh%202020_%20Sleep%20and%20the%20Athlete%202021_%20Consensus%20Review_%20BJSM_%20With%20Supplementary%20Material.pdf).

## Rights, safety and experiment implications

The protein article's publisher states CC BY 4.0 with attribution, license-link
and change-indication requirements. This confirms the observed notice, not
project publication approval. The sleep PDF carries a copyright notice;
repository access alone does not establish reuse permission. LiftVault reuse
and trial full-text rights remain unresolved in this pass. No full source copies,
media, personal health data, or credentials were added to the packet.

No inference calls, app/database/config edits, source uploads, publication or
deployment. Historical answers, expected answers, hashes and failed results are
unchanged. No claimed improvement to the 0/2 verifier detection result.

Once a reviewer adjudicates the examples, a future atomic-claim verifier design
can use these as development regressions, not held-out evidence. A separately
authored and rights-cleared holdout must remain unseen during tuning. Splitting
compound fields may help expose relational/unit errors, but remains a hypothesis
and is not implemented or approved for another live batch here.

## Next steps and unresolved questions

1. Identify a reviewer with relevant exercise-science/evidence-review competence;
   disclose involvement/conflicts and record the exact artifact versions.
2. Complete the packet's original-input review before reading these proposed
   findings; then record agreements/disagreements with evidence.
3. Keep clinical/nutrition policy approval with appropriately qualified reviewers,
   source-use approval with the maintainer, and E09 with a bilingual reviewer.

Unresolved: who will perform independent review; source-use permissions for the
unresolved works; full-text appraisal; bilingual sign-off; genuinely held-out
calibration materials. This preparation cannot fill those human roles.
