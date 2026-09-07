import { and, desc, eq, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { uuidv7 } from "uuidv7";
import {
  knowledgeContentSchema,
  knowledgeSourceSchema,
} from "../../lib/knowledge/knowledge-card.ts";
import {
  knowledgePublicationSchema,
  publicationBlockers,
} from "../../lib/knowledge/knowledge-publication.ts";
import {
  trainingKnowledgeSources as sources,
  trainingKnowledgeCards as cards,
  trainingKnowledgeVersions as versions,
  trainingKnowledgeCitations as citations,
} from "../db/schema/training-knowledge.ts";
import { knowledgeFingerprint } from "./knowledge-fingerprint.ts";

export class KnowledgePublicationError extends Error {}

export type KnowledgePublicationResult = {
  mode: "dry-run" | "publish";
  sources: { key: string; action: "create-permitted" | "permit" | "unchanged" }[];
  cards: {
    key: string;
    version: number;
    action: "create-and-approve" | "approve-draft" | "unchanged";
    retiresVersion: number | null;
  }[];
};

/** No app environment or singleton DB import: only the maintenance CLI calls this. */
export async function publishTrainingKnowledge(
  db: Pick<NodePgDatabase, "transaction">,
  input: unknown,
  options: { mode: "dry-run" } | { mode: "publish"; backupConfirmed: true },
): Promise<KnowledgePublicationResult> {
  if (
    options.mode !== "dry-run" &&
    (options.mode !== "publish" || options.backupConfirmed !== true)
  ) {
    throw new KnowledgePublicationError(
      "Explicit publication and verified-backup acknowledgement required.",
    );
  }
  const packet = knowledgePublicationSchema.parse(input);
  return db.transaction(
    async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '15s'`);
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
      if (options.mode === "publish") {
        // Bounded, rare maintenance: serialize against ALL writers, including draft
        // ingestion and source retraction. Ordinary retrieval remains available.
        await tx.execute(sql`LOCK TABLE training_knowledge_sources, training_knowledge_cards,
        training_knowledge_versions, training_knowledge_citations IN SHARE ROW EXCLUSIVE MODE`);
      }
      const clock = await tx.execute<{ now: Date }>(sql`SELECT now() AS now`);
      const blockers = publicationBlockers(packet, new Date(clock.rows[0]!.now));
      if (blockers.length) throw new KnowledgePublicationError(blockers.join("; "));

      const result: KnowledgePublicationResult = {
        mode: options.mode,
        sources: [],
        cards: [],
      };
      const sourceIds = new Map<string, string>();
      for (const source of [...packet.sources].sort((a, b) =>
        a.key.localeCompare(b.key),
      )) {
        const { reuseStatus: _reuseStatus, ...metadata } = source;
        const [existing] = await tx
          .select()
          .from(sources)
          .where(eq(sources.key, source.key));
        if (
          existing &&
          JSON.stringify(
            knowledgeSourceSchema.parse({
              key: existing.key,
              title: existing.title,
              url: existing.url,
              publishedOn: existing.publishedOn,
              accessedOn: existing.accessedOn,
              reuseNotes: existing.reuseNotes,
            }),
          ) !== JSON.stringify(metadata)
        ) {
          throw new KnowledgePublicationError(
            "Source metadata conflict; retain the original and use a new source key.",
          );
        }
        if (
          existing &&
          (existing.status !== "active" || existing.reuseStatus === "prohibited")
        ) {
          throw new KnowledgePublicationError(
            "Retracted or prohibited sources cannot be published or implicitly unblocked.",
          );
        }
        const id = existing?.id ?? uuidv7();
        sourceIds.set(source.key, id);
        const action = !existing
          ? "create-permitted"
          : existing.reuseStatus === "pending"
            ? "permit"
            : "unchanged";
        result.sources.push({ key: source.key, action });
        if (options.mode === "publish") {
          if (!existing)
            await tx
              .insert(sources)
              .values({ ...metadata, id, reuseStatus: "permitted" });
          else if (action === "permit")
            await tx
              .update(sources)
              .set({ reuseStatus: "permitted" })
              .where(eq(sources.id, id));
        }
      }

      for (const card of [...packet.cards].sort((a, b) =>
        a.cardKey.localeCompare(b.cardKey),
      )) {
        const refs = card.citations.map((citation) => ({
          sourceId: sourceIds.get(citation.sourceKey)!,
          locator: citation.locator,
        }));
        const fingerprint = knowledgeFingerprint({
          content: card.content,
          citations: refs,
        });
        const [identity] = await tx
          .select()
          .from(cards)
          .where(eq(cards.key, card.cardKey));
        const cardId = identity?.id ?? uuidv7();
        let [same] = identity
          ? await tx
              .select()
              .from(versions)
              .where(
                and(eq(versions.cardId, cardId), eq(versions.contentHash, fingerprint)),
              )
          : [];
        if (identity && !same) {
          // Legacy fingerprints may preserve uppercase UUID spelling, while
          // PostgreSQL returns lowercase. Compare actual provenance without
          // rewriting immutable hashes or allocating an equivalent version.
          [same] = await tx
            .select()
            .from(versions)
            .where(
              and(
                eq(versions.cardId, cardId),
                eq(versions.content, card.content),
                sql`(SELECT count(*) FROM ${citations}
                    WHERE ${citations.versionId} = ${versions.id}) = ${refs.length}`,
                sql`NOT EXISTS (SELECT 1 FROM ${citations}
                    WHERE ${citations.versionId} = ${versions.id} AND NOT (${or(
                      ...refs.map((ref) =>
                        and(
                          eq(citations.sourceId, ref.sourceId),
                          eq(citations.locator, ref.locator),
                        ),
                      ),
                    )}))`,
              ),
            )
            .orderBy(desc(versions.version))
            .limit(1);
        }
        if (same) {
          const storedRefs = await tx
            .select({ sourceId: citations.sourceId, locator: citations.locator })
            .from(citations)
            .where(eq(citations.versionId, same.id));
          if (
            knowledgeFingerprint({
              content: knowledgeContentSchema.parse(same.content),
              citations: storedRefs,
            }) !== fingerprint
          ) {
            throw new KnowledgePublicationError(
              "Stored provenance does not match the reviewed packet; refusing approval.",
            );
          }
        }
        if (same?.status === "retired")
          throw new KnowledgePublicationError(
            "Retired versions cannot be republished; submit new reviewed content.",
          );
        const attestation = card.review!;
        if (same?.status === "approved") {
          if (
            same.reviewedBy !== attestation.reviewedBy ||
            same.reviewerQualification !== attestation.reviewerQualification ||
            same.reviewRationale !== attestation.reviewRationale ||
            same.reviewedAt?.getTime() !== new Date(attestation.reviewedAt).getTime()
          ) {
            throw new KnowledgePublicationError(
              "Existing approval metadata differs; an immutable review cannot be rewritten.",
            );
          }
          result.cards.push({
            key: card.cardKey,
            version: same.version,
            action: "unchanged",
            retiresVersion: null,
          });
          continue;
        }
        const [approved] = identity
          ? await tx
              .select()
              .from(versions)
              .where(and(eq(versions.cardId, cardId), eq(versions.status, "approved")))
          : [];
        if ((approved?.version ?? null) !== card.supersedesVersion) {
          throw new KnowledgePublicationError(
            "Stale supersedesVersion; explicitly name the currently approved version or null when none exists.",
          );
        }
        const [last] = identity
          ? await tx
              .select({ version: versions.version })
              .from(versions)
              .where(eq(versions.cardId, cardId))
              .orderBy(desc(versions.version))
              .limit(1)
          : [];
        const version = same?.version ?? (last?.version ?? 0) + 1;
        if (approved && version <= approved.version)
          throw new KnowledgePublicationError(
            "An older draft cannot replace a newer approved version.",
          );
        result.cards.push({
          key: card.cardKey,
          version,
          action: same ? "approve-draft" : "create-and-approve",
          retiresVersion: approved?.version ?? null,
        });
        if (options.mode === "dry-run") continue;
        if (!identity) await tx.insert(cards).values({ id: cardId, key: card.cardKey });
        const versionId = same?.id ?? uuidv7();
        if (!same) {
          await tx.insert(versions).values({
            id: versionId,
            cardId,
            version,
            content: card.content,
            contentHash: fingerprint,
          });
          await tx.insert(citations).values(refs.map((ref) => ({ ...ref, versionId })));
        }
        if (approved)
          await tx
            .update(versions)
            .set({ status: "retired" })
            .where(eq(versions.id, approved.id));
        await tx
          .update(versions)
          .set({
            status: "approved",
            reviewedBy: attestation.reviewedBy,
            reviewerQualification: attestation.reviewerQualification,
            reviewRationale: attestation.reviewRationale,
            reviewedAt: new Date(attestation.reviewedAt),
          })
          .where(eq(versions.id, versionId));
      }
      return result;
    },
    options.mode === "dry-run"
      ? { isolationLevel: "repeatable read", accessMode: "read only" }
      : { isolationLevel: "read committed" },
  );
}
