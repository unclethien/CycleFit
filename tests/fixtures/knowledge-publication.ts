import type { KnowledgePublication } from "../../src/lib/knowledge/knowledge-publication.ts";
import { knowledgeContent, knowledgeSource } from "./training-knowledge";

/** Synthetic contract data only. Never use as evidence or publish to a real corpus. */
export function publicationPacket(): KnowledgePublication {
  return {
    schemaVersion: 1,
    sources: [{ ...knowledgeSource, reuseStatus: "permitted" }],
    cards: [
      {
        cardKey: "synthetic-card",
        content: { ...knowledgeContent },
        citations: [{ sourceKey: knowledgeSource.key, locator: "Synthetic section 1" }],
        supersedesVersion: null,
        review: {
          decision: "approved",
          reviewedBy: "Synthetic reviewer",
          reviewerQualification: "Contract fixture, not a real qualification",
          reviewRationale: "For automated tests only; not evidence approval",
          reviewedAt: "2026-01-01T00:00:00Z",
        },
      },
    ],
  };
}
