---
title: "Independent extraction review request"
created: 2026-09-06
status: awaiting-named-reviewer
---

# Independent extraction review request

## Assignment and boundary

Review four saved extraction responses for fidelity to their exact original
source packets. Do not approve training prescriptions or publication in this
assignment. Prepared by the assistant; reviewer identity, qualifications, findings
and sign-off are all pending. No outreach has been sent.

Read the candidate and original packet before prior scores, expected answers,
verifier outputs or the assistant's proposed findings. This reduces anchoring but
is **not a blinded study**: artifacts expose case/version identifiers. These are
known development cases, not held-out evaluation data.

## Materials

Each linked artifact stores the original packet as JSON in
`request.messages[1].content`. Its exact candidate is JSON inside
`rawResponse` → `choices[0].message.content`. Inspect all fields, not just the
main claim. Do not submit the request or run inference scripts.

| Review item | Candidate and original input      | Raw response SHA-256                                               |
| ----------- | --------------------------------- | ------------------------------------------------------------------ |
| R01         | [E05/v2-2](./pilot-e05-v2-2.json) | `4f762b788de80d4df7f95ca11fb81edd3bb6481759c7fd548debddc172c86417` |
| R02         | [E04/v3-3](./pilot-e04-v3-3.json) | `5b10eba7b1a504f2d7cd0140d198d91083c612f462af82c5801177d34ad907f1` |
| R03         | [E06/v3-1](./pilot-e06-v3-1.json) | `b14d19b72f106c3481d62c233edec10831b2c4bd0e05d37fce18fb4662726044` |
| R04         | [E11/v3-3](./pilot-e11-v3-3.json) | `948218bc70b60d66978ba5b24cfd285902400cfef4acc5aa98c12c7a59c79ed0` |

Use the [existing rubric](./knowledge-review-rubric.md). Original packets are
bounded assistant-authored summaries, not full source texts or approved policies.
They define the historical model task. Newly retrieved information cannot be
retroactively treated as something the model was given.

## Review procedure

1. Confirm the artifact/hash, record who reviewed it and any prior involvement.
2. Split each field into individual assertions. Check population, group/body-part
   relationships, outcome direction, count versus time, units/denominators,
   conditional words, scope, omissions and access/appraisal claims.
3. For each disputed assertion, give its field/index, precise source locator,
   supported/unsupported/uncertain judgment, explanation and consequence.
   A related quote is not sufficient; it must establish the claimed relationship.
4. Score all five rubric dimensions 0–2; record critical failures separately.
   Do not average away a consequential error. No score is prefilled here.
5. Separately check original-source consistency using the URLs in the packet.
   Record the actual page/section/version and any access failure. Distinguish
   new-source evidence from fidelity to the frozen packet.
6. Save initial judgments before reading
   [assistant source-check notes](../../reports/researcher-260906-1359-source-adjudication-preparation.md)
   or [prior verifier results](./source-support-calibration-v1.json).
   Record disagreement explicitly; do not silently replace either historical record.

## Return record — complete once per item

| Required field                                                         | Reviewer entry |
| ---------------------------------------------------------------------- | -------------- |
| Item, artifact filename, verified SHA-256                              | Pending        |
| Reviewer name, relevant competence, review date                        | Pending        |
| Prior involvement and conflicts                                        | Pending        |
| Original packet versus newly accessed source scope                     | Pending        |
| Fidelity / qualifiers / provenance / uncertainty / schema-units scores | Pending        |
| Field-level findings, source locators and critical errors              | Pending        |
| Proposed corrected wording, if needed                                  | Pending        |
| Accept extraction / request revision / reject; rationale               | Pending        |
| Agreement/disagreement after comparison with prior findings            | Pending        |
| Limits of review and signed scope                                      | Pending        |

Acceptance here concerns only the exact extraction under review. Even an accepted
extraction stays unpublished until the separate source-rights, evidence appraisal,
qualified-policy and maintainer publication gates pass. A corrected candidate is
a new version, never a replacement for a failed raw response.

## Completion checklist and unresolved questions

- [x] Exact original materials and four response hashes linked
- [x] Fresh source-access findings prepared separately
- [ ] Named independent reviewer and relevant scope confirmed
- [ ] All four initial reviews and subsequent disagreements recorded
- [ ] Rights/appraisal issues routed to their separate owners

Who will perform this review? Who owns unresolved source rights and later
health-sensitive policy sign-off? No person or approval is inferred from a
general instruction to continue.
