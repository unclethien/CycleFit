import "server-only";
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  knowledgeDraftSchema,
  knowledgeSourceSchema,
  type KnowledgeQuery,
} from "@/lib/knowledge/knowledge-card";
import { db } from "@/server/db/client";
import {
  trainingKnowledgeCards as cards,
  trainingKnowledgeCitations as citations,
  trainingKnowledgeSources as sources,
  trainingKnowledgeVersions as versions,
} from "@/server/db/schema";

export class KnowledgeConflictError extends Error {}

/** Maintenance-only candidate ingestion. Never approves source reuse or card content. */
export async function createKnowledgeSource(input: unknown): Promise<string> {
  const value = knowledgeSourceSchema.parse(input);
  const [created] = await db
    .insert(sources)
    .values(value)
    .onConflictDoNothing({ target: sources.key })
    .returning({ id: sources.id });
  if (created) return created.id;
  const [existing] = await db.select().from(sources).where(eq(sources.key, value.key));
  const metadata = existing
    ? {
        key: existing.key,
        title: existing.title,
        url: existing.url,
        publishedOn: existing.publishedOn,
        accessedOn: existing.accessedOn,
        reuseNotes: existing.reuseNotes,
      }
    : null;
  if (!existing || JSON.stringify(metadata) !== JSON.stringify(value)) {
    throw new KnowledgeConflictError(
      "Source identity already exists with different metadata.",
    );
  }
  return existing.id;
}

export async function createKnowledgeDraft(
  input: unknown,
): Promise<{ id: string; version: number; created: boolean }> {
  const value = knowledgeDraftSchema.parse(input);
  const orderedCitations = [...value.citations].sort((a, b) =>
    a.sourceId.localeCompare(b.sourceId),
  );
  const hash = createHash("sha256")
    .update(JSON.stringify({ content: value.content, citations: orderedCitations }))
    .digest("hex");
  return db.transaction(async (tx) => {
    await tx
      .insert(cards)
      .values({ key: value.cardKey })
      .onConflictDoNothing({ target: cards.key });
    const [card] = await tx
      .select({ id: cards.id })
      .from(cards)
      .where(eq(cards.key, value.cardKey))
      .for("update");
    if (!card)
      throw new KnowledgeConflictError("Card identity could not be allocated.");
    const [same] = await tx
      .select({ id: versions.id, version: versions.version })
      .from(versions)
      .where(and(eq(versions.cardId, card.id), eq(versions.contentHash, hash)));
    if (same) return { ...same, created: false };
    const found = await tx
      .select({ id: sources.id })
      .from(sources)
      .where(
        inArray(
          sources.id,
          orderedCitations.map((ref) => ref.sourceId),
        ),
      );
    if (found.length !== orderedCitations.length)
      throw new KnowledgeConflictError("Every citation must name an existing source.");
    const [last] = await tx
      .select({ version: versions.version })
      .from(versions)
      .where(eq(versions.cardId, card.id))
      .orderBy(desc(versions.version))
      .limit(1);
    const [created] = await tx
      .insert(versions)
      .values({
        cardId: card.id,
        version: (last?.version ?? 0) + 1,
        content: value.content,
        contentHash: hash,
      })
      .returning({ id: versions.id, version: versions.version });
    if (!created)
      throw new KnowledgeConflictError("Card version could not be allocated.");
    await tx
      .insert(citations)
      .values(orderedCitations.map((ref) => ({ ...ref, versionId: created.id })));
    return { ...created, created: true };
  });
}

// A bounded initial corpus. Overflow is explicit, never a silently truncated ranking.
export const MAX_ELIGIBLE_KNOWLEDGE_CARDS = 500;

/** One statement gives content and provenance a consistent retirement/retraction snapshot. */
export async function findApprovedKnowledgeCandidates(query: KnowledgeQuery) {
  return db
    .select({
      id: versions.id,
      cardKey: cards.key,
      version: versions.version,
      content: versions.content,
      citations: sql<unknown>`coalesce((
      select jsonb_agg(jsonb_build_object(
        'sourceId', s.id, 'title', s.title, 'url', s.url, 'locator', c.locator,
        'status', s.status, 'reuseStatus', s.reuse_status
      ) order by s.id)
      from training_knowledge_citations c
      join training_knowledge_sources s on s.id = c.source_id
      where c.version_id = ${versions.id}
    ), '[]'::jsonb)`,
    })
    .from(versions)
    .innerJoin(cards, eq(cards.id, versions.cardId))
    .where(
      and(
        eq(versions.status, "approved"),
        sql`${versions.reviewedAt} <= now()`,
        sql`${versions.content}->>'scope' = 'fitness'`,
        sql`${versions.content}->'populations' @> ${JSON.stringify([query.population])}::jsonb`,
        sql`${versions.content}->'experiences' @> ${JSON.stringify([query.experience])}::jsonb`,
        sql`${versions.content}->'goals' @> ${JSON.stringify([query.goal])}::jsonb`,
        sql`${versions.content}->'topics' ?| ${sql.param(query.topics)}::text[]`,
        sql`${JSON.stringify(query.contextTags)}::jsonb @> (${versions.content}->'requiredContextTags')`,
        sql`NOT (${versions.content}->'excludedContextTags' ?| ${sql.param(query.contextTags)}::text[])`,
        sql`EXISTS (select 1 from training_knowledge_citations c where c.version_id = ${versions.id})`,
        sql`NOT EXISTS (
      select 1 from training_knowledge_citations c
      join training_knowledge_sources s on s.id = c.source_id
      where c.version_id = ${versions.id} and (s.status <> 'active' or s.reuse_status <> 'permitted')
    )`,
      ),
    )
    .orderBy(cards.key, versions.version)
    .limit(MAX_ELIGIBLE_KNOWLEDGE_CARDS + 1);
}
