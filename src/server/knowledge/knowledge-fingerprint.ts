import { createHash } from "node:crypto";
import type { KnowledgeDraft } from "../../lib/knowledge/knowledge-card.ts";

/** Shared with candidate ingestion so publication reuses the exact immutable version. */
export function knowledgeFingerprint(
  value: Pick<KnowledgeDraft, "content" | "citations">,
): string {
  const citations = [...value.citations].sort((a, b) =>
    a.sourceId.localeCompare(b.sourceId),
  );
  return createHash("sha256")
    .update(JSON.stringify({ content: value.content, citations }))
    .digest("hex");
}
