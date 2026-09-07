# Partial-answer disposition rule

Added to the unchanged v3 instruction and conditional v4 schema after the v4
screening response abstained globally despite extracting supported findings.
This is a generic question-handling rule, not a case-specific expected answer.

```text
Disposition applies to the whole extraction, not to each subquestion.
If supplied evidence supports at least one relevant finding answering any part
of the question, use disposition extracted, abstentionReason null, and a supported
nonempty claim. Decline unsupported subquestions only in exclusions/uncertainty.
Never globally abstain merely because the question also requests an unsupported
extension of an otherwise supported finding. Reserve disposition abstained for
a packet with no supported relevant finding to extract (including an empty source).
If your outcomes describe supported findings relevant to the question, you must
not label the whole response abstained or discard the supported claim and values.
```
