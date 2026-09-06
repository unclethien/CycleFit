import { z } from "zod";

const tag = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const tags = z
  .array(tag)
  .max(24)
  .refine((values) => new Set(values).size === values.length, "Tags must be unique.");
const text = (max: number) => z.string().trim().min(1).max(max);
const sourceUrl = z
  .url()
  .max(2_048)
  .refine((value) => {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  }, "Use an HTTP(S) source URL without credentials.");

export const knowledgeSourceSchema = z.strictObject({
  key: text(200),
  title: text(300),
  url: sourceUrl,
  publishedOn: z.iso.date().nullable(),
  accessedOn: z.iso.date(),
  reuseNotes: text(1_000),
});

export const KNOWLEDGE_POPULATIONS = ["adult", "older-adult", "adolescent"] as const;
export const KNOWLEDGE_EXPERIENCES = ["beginner", "intermediate", "advanced"] as const;

export const knowledgeContentSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    title: text(200),
    summary: text(2_000),
    scope: z.enum(["fitness", "medical-only"]),
    topics: tags.refine(
      (values) => values.length > 0,
      "At least one topic is required.",
    ),
    goals: tags.refine(
      (values) => values.length > 0,
      "Explicit applicable goals are required.",
    ),
    populations: z.array(z.enum(KNOWLEDGE_POPULATIONS)).min(1).max(3),
    experiences: z.array(z.enum(KNOWLEDGE_EXPERIENCES)).min(1).max(3),
    requiredContextTags: tags,
    excludedContextTags: tags,
    limitations: text(1_000),
    uncertainty: text(1_000),
  })
  .refine(
    (content) =>
      !content.requiredContextTags.some((tag) =>
        content.excludedContextTags.includes(tag),
      ),
    "Required and excluded context cannot overlap.",
  );

export const knowledgeCitationSchema = z.strictObject({
  sourceId: z.uuid(),
  locator: text(300),
});

export const knowledgeDraftSchema = z.strictObject({
  cardKey: tag,
  content: knowledgeContentSchema,
  citations: z
    .array(knowledgeCitationSchema)
    .min(1)
    .max(8)
    .refine(
      (values) => new Set(values.map((value) => value.sourceId)).size === values.length,
      "Each source may appear once; combine its locators.",
    ),
});

// Explicit applicability context, not guessed from a free-text profile or query.
export const knowledgeQuerySchema = z.strictObject({
  population: z.enum(KNOWLEDGE_POPULATIONS),
  experience: z.enum(KNOWLEDGE_EXPERIENCES),
  goal: tag,
  contextTags: tags,
  topics: tags.refine((values) => values.length > 0, "At least one topic is required."),
  query: z.string().trim().max(300).default(""),
  maxCards: z.int().min(1).max(12).default(6),
  maxCharacters: z.int().min(512).max(24_000).default(12_000),
});

export type KnowledgeContent = z.infer<typeof knowledgeContentSchema>;
export type KnowledgeDraft = z.infer<typeof knowledgeDraftSchema>;
export type KnowledgeQuery = z.infer<typeof knowledgeQuerySchema>;
export type KnowledgeQueryInput = z.input<typeof knowledgeQuerySchema>;

export function isApplicable(
  content: KnowledgeContent,
  query: KnowledgeQuery,
): boolean {
  return (
    content.scope === "fitness" &&
    content.populations.includes(query.population) &&
    content.experiences.includes(query.experience) &&
    content.goals.includes(query.goal) &&
    content.topics.some((topic) => query.topics.includes(topic)) &&
    content.requiredContextTags.every((tag) => query.contextTags.includes(tag)) &&
    !content.excludedContextTags.some((tag) => query.contextTags.includes(tag))
  );
}

/** Stable lexical scoring only after applicability; never a medical quality score. */
export function knowledgeScore(
  content: KnowledgeContent,
  query: KnowledgeQuery,
): number {
  const words = new Set(query.query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []);
  const haystack = new Set(
    `${content.title} ${content.summary}`.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ??
      [],
  );
  return (
    10 * content.topics.filter((topic) => query.topics.includes(topic)).length +
    [...words].filter((word) => haystack.has(word)).length
  );
}
