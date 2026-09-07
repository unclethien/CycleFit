import { z } from "zod";
import { knowledgeContentSchema, knowledgeSourceSchema } from "./knowledge-card.ts";

export const MAX_KNOWLEDGE_PACKET_BYTES = 1_048_576;
const key = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const review = z.strictObject({
  decision: z.literal("approved"),
  reviewedBy: z.string().trim().min(1).max(200),
  reviewerQualification: z.string().trim().min(1).max(500),
  reviewRationale: z.string().trim().min(1).max(2_000),
  reviewedAt: z.iso.datetime({ offset: true }),
});

/** Portable source keys are resolved to database UUIDs only by maintenance tooling. */
export const knowledgePublicationSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    sources: z
      .array(
        knowledgeSourceSchema.extend({
          reuseStatus: z.enum(["pending", "permitted", "prohibited"]),
        }),
      )
      .min(1)
      .max(100),
    cards: z
      .array(
        z.strictObject({
          cardKey: key,
          content: knowledgeContentSchema,
          citations: z
            .array(
              z.strictObject({
                sourceKey: knowledgeSourceSchema.shape.key,
                locator: z.string().trim().min(1).max(300),
              }),
            )
            .min(1)
            .max(8),
          review: review.nullable(),
          supersedesVersion: z.number().int().positive().nullable(),
        }),
      )
      .min(1)
      .max(50),
  })
  .superRefine((packet, ctx) => {
    const sourceKeys = new Set<string>();
    packet.sources.forEach((source, index) => {
      if (sourceKeys.has(source.key))
        ctx.addIssue({
          code: "custom",
          path: ["sources", index, "key"],
          message: "Duplicate source key.",
        });
      sourceKeys.add(source.key);
    });
    const used = new Set<string>();
    const cardKeys = new Set<string>();
    packet.cards.forEach((card, index) => {
      if (cardKeys.has(card.cardKey))
        ctx.addIssue({
          code: "custom",
          path: ["cards", index, "cardKey"],
          message: "Duplicate card key.",
        });
      cardKeys.add(card.cardKey);
      const cited = new Set<string>();
      card.citations.forEach((citation, ref) => {
        if (!sourceKeys.has(citation.sourceKey) || cited.has(citation.sourceKey)) {
          ctx.addIssue({
            code: "custom",
            path: ["cards", index, "citations", ref],
            message: "Citation must name a unique source in this packet.",
          });
        }
        cited.add(citation.sourceKey);
        used.add(citation.sourceKey);
      });
    });
    packet.sources.forEach((source, index) => {
      if (!used.has(source.key))
        ctx.addIssue({
          code: "custom",
          path: ["sources", index],
          message: "Unreferenced source.",
        });
    });
  });

export type KnowledgePublication = z.infer<typeof knowledgePublicationSchema>;

/** Machine checks cannot establish reviewer authenticity or scientific validity. */
export function publicationBlockers(packet: KnowledgePublication, now: Date): string[] {
  const blockers: string[] = [];
  packet.sources.forEach((source, i) => {
    if (source.reuseStatus !== "permitted")
      blockers.push(`sources.${i}.reuseStatus: explicit permitted reuse required`);
  });
  packet.cards.forEach((card, i) => {
    if (!card.review) blockers.push(`cards.${i}.review: qualified review required`);
    else if (new Date(card.review.reviewedAt).getTime() > now.getTime())
      blockers.push(`cards.${i}.review.reviewedAt: future review forbidden`);
  });
  return blockers;
}
