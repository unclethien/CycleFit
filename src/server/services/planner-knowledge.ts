import "server-only";
import { z } from "zod";
import {
  isApplicable,
  knowledgeContentSchema,
  knowledgeQuerySchema,
  knowledgeScore,
  knowledgeSourceSchema,
  type KnowledgeQueryInput,
} from "@/lib/knowledge/knowledge-card";
import {
  findApprovedKnowledgeCandidates,
  MAX_ELIGIBLE_KNOWLEDGE_CARDS,
} from "@/server/repositories/training-knowledge";

const citationSchema = z.strictObject({
  sourceId: z.uuid(),
  title: knowledgeSourceSchema.shape.title,
  url: knowledgeSourceSchema.shape.url,
  locator: z.string().trim().min(1).max(300),
  status: z.literal("active"),
  reuseStatus: z.literal("permitted"),
});
const citationsSchema = z.array(citationSchema).min(1).max(8);

export type PlannerKnowledgeCard = {
  id: string;
  cardKey: string;
  version: number;
  title: string;
  summary: string;
  limitations: string;
  uncertainty: string;
  citations: { sourceId: string; title: string; url: string; locator: string }[];
};
export type PlannerKnowledgeResult = {
  status: "ready" | "no_applicable_knowledge" | "capacity_exceeded";
  cards: PlannerKnowledgeCard[];
  warning: string | null;
};

/** Not wired into generation yet. Never treats absence as reviewed policy. */
export async function getPlannerKnowledge(
  input: KnowledgeQueryInput,
): Promise<PlannerKnowledgeResult> {
  const query = knowledgeQuerySchema.parse(input);
  const rows = await findApprovedKnowledgeCandidates(query);
  if (rows.length > MAX_ELIGIBLE_KNOWLEDGE_CARDS)
    return {
      status: "capacity_exceeded",
      cards: [],
      warning:
        "The eligible knowledge corpus exceeds the retrieval limit; no evidence was selected.",
    };
  const ranked = rows
    .flatMap((row) => {
      const content = knowledgeContentSchema.safeParse(row.content);
      const refs = citationsSchema.safeParse(row.citations);
      if (!content.success || !refs.success || !isApplicable(content.data, query))
        return [];
      const card: PlannerKnowledgeCard = {
        id: row.id,
        cardKey: row.cardKey,
        version: row.version,
        title: content.data.title,
        summary: content.data.summary,
        limitations: content.data.limitations,
        uncertainty: content.data.uncertainty,
        citations: refs.data.map(
          ({ status: _status, reuseStatus: _reuse, ...ref }) => ref,
        ),
      };
      return [{ card, score: knowledgeScore(content.data, query) }];
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        (a.card.cardKey < b.card.cardKey
          ? -1
          : a.card.cardKey > b.card.cardKey
            ? 1
            : b.card.version - a.card.version),
    );

  const cards: PlannerKnowledgeCard[] = [];
  for (const entry of ranked) {
    if (cards.length >= query.maxCards) break;
    // Whole cards only: never truncate away limitations or source locators.
    if (JSON.stringify([...cards, entry.card]).length <= query.maxCharacters)
      cards.push(entry.card);
  }
  return cards.length
    ? { status: "ready", cards, warning: null }
    : {
        status: "no_applicable_knowledge",
        cards: [],
        warning:
          "No reviewed knowledge fits this context and evidence budget. Use the existing planner without evidence-backed claims.",
      };
}
