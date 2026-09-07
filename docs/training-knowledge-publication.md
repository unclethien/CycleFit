# Training-knowledge publication

This is a maintenance workflow for a trusted database operator, not an approval
screen or an AI reviewer. Open WebUI research output remains a candidate until a
qualified person reviews the exact card, its applicability, limitations and cited
passages. Structural validation does not establish scientific validity, reviewer
credentials, or permission to reuse a source.

Publishing here does **not** connect knowledge to workout generation. CycleFit's
existing OmniRouter and deterministic template paths remain unchanged.

## Prepare a packet

Use Node 24+ and the repository's installed dependencies. Supply `DATABASE_URL`
for the intended database; the package command also loads `.env` and `.env.local`.
Verify the target privately before any write. Do not commit credentials, reviewer
personal information, or private research packets.

The [packet schema](../src/lib/knowledge/knowledge-publication.ts) accepts a
regular UTF-8 JSON file up to 1 MiB, 50 cards and 100 sources. It reuses the
[content/source contracts](../src/lib/knowledge/knowledge-card.ts). Each citation
must name one unique source within the packet; all supplied sources must be cited.
Source locators identify the passage actually reviewed, not merely a homepage.

This deliberately **unpublishable, synthetic shape example** is not training
evidence. Replace it with genuinely appraised content; do not approve the example:

```json
{
  "schemaVersion": 1,
  "sources": [
    {
      "key": "synthetic-source",
      "title": "Synthetic source — not evidence",
      "url": "https://example.org/source",
      "publishedOn": null,
      "accessedOn": "2026-09-07",
      "reuseNotes": "Not assessed; example only",
      "reuseStatus": "pending"
    }
  ],
  "cards": [
    {
      "cardKey": "synthetic-card",
      "content": {
        "schemaVersion": 1,
        "title": "Synthetic example",
        "summary": "Schema demonstration only; not exercise advice.",
        "scope": "fitness",
        "topics": ["planning"],
        "goals": ["strength"],
        "populations": ["adult"],
        "experiences": ["beginner"],
        "requiredContextTags": [],
        "excludedContextTags": ["pain-reported"],
        "limitations": "No real evidence was appraised.",
        "uncertainty": "No efficacy claim is made."
      },
      "citations": [{ "sourceKey": "synthetic-source", "locator": "Example section" }],
      "review": null,
      "supersedesVersion": null
    }
  ]
}
```

An eligible packet requires every source's `reuseStatus` to be `permitted`, with
a defensible reuse decision, and every card's `review` to contain:

- `decision`: `approved`;
- `reviewedBy`, `reviewerQualification`, `reviewRationale`: genuine, nonblank
  attestations from the completed review;
- `reviewedAt`: the actual review timestamp in ISO 8601 with `Z` or an offset,
  not a future date.

Do not fill these fields with model-generated credentials or invented approvals.
If no qualified reviewer is available, keep candidates unpublished.

## Preview, then explicitly publish

```sh
pnpm knowledge:publish --help
pnpm knowledge:publish --file /path/to/reviewed-packet.json
```

The default is a database-enforced **read-only transaction**. `--dry-run` is
equivalent. Invalid or unreviewed packets exit nonzero, reporting field paths or
blockers; eligible packets report source actions and card versions, including the
approved version that would be retired. Output omits evidence and reviewer text.
Identifiers are still printed, so use non-sensitive keys.

After inspecting the preview, back up the correct target database and verify the
backup using the [backup/restore procedure](./BACKUP_RESTORE.md). Then:

```sh
pnpm knowledge:publish --file /path/to/reviewed-packet.json --publish --backup-confirmed
```

`--backup-confirmed` is your acknowledgement, **not an automated backup or proof of
recoverability**. Publication revalidates the packet and database state under
maintenance locks, then commits all changes together. Ordinary reads remain
available; competing writes may wait. Lock/statement timeouts fail the operation.
A preview is not a reservation, so publish can reject a now-stale replacement.

## Versions, conflicts and recovery

- Keep existing source metadata exact, including the original access date and
  reuse notes. Conflicting metadata requires a distinct source key; the command
  does not rewrite provenance or unblock prohibited/retracted sources.
- An explicit permitted decision can move a source from pending to permitted.
  This is source-wide and can affect retrieval of **all** approved cards citing it.
- `supersedesVersion: null` requires no current approval. A replacement must name
  the currently approved version. Approval of the replacement retires the old
  version without deleting its content, citations or review.
- Identical content plus citations reuses an existing draft. An already-approved
  version with identical review metadata is a no-op, including replay of the
  original replacement packet. This no-op does not reapply `supersedesVersion`.
- Retired versions cannot be resurrected; older drafts cannot replace newer
  approvals. Corrections require new reviewed content and an explicit expected
  approved version. There is no destructive undo command.
- A batch error rolls back its database changes. If a connection is lost during
  commit, the outcome may be unknown: inspect state before retrying. Identical
  successful publication can be replayed safely. Use database restoration only
  through the recovery procedure, considering unrelated data written since backup.

The [maintenance service](../src/server/knowledge/publish-training-knowledge.ts)
owns these rules. Candidate ingestion still cannot approve content. Runtime
grounding and qualified review of a real corpus remain separate acceptance gates.
