import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, pool } from "@/server/db/client";
import {
  trainingKnowledgeSources as sources,
  trainingKnowledgeVersions as versions,
} from "@/server/db/schema";
import {
  createKnowledgeDraft,
  createKnowledgeSource,
} from "@/server/repositories/training-knowledge";
import { getPlannerKnowledge } from "@/server/services/planner-knowledge";
import {
  knowledgeContent,
  knowledgeQuery,
  knowledgeSource,
} from "../fixtures/training-knowledge";
import type { KnowledgeContent } from "@/lib/knowledge/knowledge-card";

async function reset() {
  await pool.query(
    "TRUNCATE training_knowledge_citations, training_knowledge_versions, training_knowledge_cards, training_knowledge_sources",
  );
}
beforeEach(reset);
afterAll(async () => {
  await reset();
  await pool.end();
});

async function fixture(cardKey = "example", patch: Partial<KnowledgeContent> = {}) {
  const sourceId = await createKnowledgeSource(knowledgeSource);
  const result = await createKnowledgeDraft({
    cardKey,
    content: { ...knowledgeContent, ...patch },
    citations: [{ sourceId, locator: "Synthetic section 1" }],
  });
  return { ...result, sourceId };
}

/**
 * Test-only attestation bypasses maintenance tooling to exercise database guards.
 *
 * The review timestamp comes from the database, not this process. Both the
 * approval guard and the retrieval filter compare `reviewed_at` against the
 * database clock, so a host clock even milliseconds ahead of the database would
 * make a just-now attestation read as future-dated. Real attestations carry a
 * reviewer's own past timestamp and are never this close to the boundary.
 */
async function approve(id: string, sourceId: string) {
  await db
    .update(sources)
    .set({ reuseStatus: "permitted" })
    .where(eq(sources.id, sourceId));
  await db
    .update(versions)
    .set({
      status: "approved",
      reviewedBy: "Synthetic test reviewer",
      reviewerQualification: "Fixture only",
      reviewRationale: "Tests storage contract, not source quality",
      reviewedAt: sql`now()`,
    })
    .where(eq(versions.id, id));
}

describe("training knowledge persistence and retrieval", () => {
  it("rejects a whole card when any one of its sources becomes blocked", async () => {
    const first = await createKnowledgeSource(knowledgeSource);
    const second = await createKnowledgeSource({
      ...knowledgeSource,
      key: "second-source",
      url: "https://example.org/second",
    });
    const row = await createKnowledgeDraft({
      cardKey: "two-sources",
      content: knowledgeContent,
      citations: [
        { sourceId: first, locator: "Section 1" },
        { sourceId: second, locator: "Section 2" },
      ],
    });
    await db
      .update(sources)
      .set({ reuseStatus: "permitted" })
      .where(eq(sources.id, second));
    await approve(row.id, first);
    expect(
      (await getPlannerKnowledge(knowledgeQuery)).cards[0]?.citations,
    ).toHaveLength(2);
    await db.update(sources).set({ status: "retracted" }).where(eq(sources.id, second));
    expect((await getPlannerKnowledge(knowledgeQuery)).cards).toEqual([]);
  });

  it("prevents future reviews and changes to identities, citations and approval attestations", async () => {
    const row = await fixture();
    await db
      .update(sources)
      .set({ reuseStatus: "permitted" })
      .where(eq(sources.id, row.sourceId));
    await expect(
      pool.query(
        "UPDATE training_knowledge_versions SET status='approved', reviewed_at=now()+interval '1 day' WHERE id=$1",
        [row.id],
      ),
    ).rejects.toThrow("future-dated");
    await approve(row.id, row.sourceId);
    await expect(
      pool.query(
        "UPDATE training_knowledge_versions SET reviewed_by='another reviewer' WHERE id=$1",
        [row.id],
      ),
    ).rejects.toThrow("immutable");
    await expect(
      pool.query(
        "UPDATE training_knowledge_cards SET key='changed' WHERE key='example'",
      ),
    ).rejects.toThrow("immutable");
    const other = await createKnowledgeSource({
      ...knowledgeSource,
      key: "another-source",
    });
    await expect(
      pool.query(
        "INSERT INTO training_knowledge_citations(version_id,source_id,locator) VALUES ($1,$2,'late citation')",
        [row.id, other],
      ),
    ).rejects.toThrow("draft knowledge");
    expect((await getPlannerKnowledge(knowledgeQuery)).cards).toHaveLength(1);
  });
  it("leaves empty and draft-only corpora unavailable without fabricated evidence", async () => {
    expect(await getPlannerKnowledge(knowledgeQuery)).toMatchObject({
      status: "no_applicable_knowledge",
      cards: [],
    });
    const draft = await fixture();
    const [stored] = await db.select().from(versions).where(eq(versions.id, draft.id));
    expect(stored).toMatchObject({
      status: "draft",
      reviewedBy: null,
      reviewedAt: null,
    });
    expect((await getPlannerKnowledge(knowledgeQuery)).cards).toEqual([]);
  });
  it("deduplicates sources and concurrent drafts without reusing conflicting metadata", async () => {
    const sourceId = await createKnowledgeSource(knowledgeSource);
    expect(await createKnowledgeSource(knowledgeSource)).toBe(sourceId);
    await expect(
      createKnowledgeSource({ ...knowledgeSource, title: "Different title" }),
    ).rejects.toThrow("different metadata");
    const input = {
      cardKey: "example",
      content: knowledgeContent,
      citations: [{ sourceId, locator: "Section 1" }],
    };
    const result = await Promise.all([
      createKnowledgeDraft(input),
      createKnowledgeDraft(input),
    ]);
    expect(result[0]?.id).toBe(result[1]?.id);
    expect(result.filter((row) => row.created)).toHaveLength(1);
    const later = await Promise.all(
      ["Second", "Third"].map((title) =>
        createKnowledgeDraft({ ...input, content: { ...knowledgeContent, title } }),
      ),
    );
    expect(later.map((row) => row.version).sort()).toEqual([2, 3]);
  });
  it("rolls back card allocation when a source does not exist", async () => {
    await expect(
      createKnowledgeDraft({
        cardKey: "missing",
        content: knowledgeContent,
        citations: [
          { sourceId: "01936b3c-0000-7000-8000-0000000000e1", locator: "Section" },
        ],
      }),
    ).rejects.toThrow("existing source");
    expect((await pool.query("SELECT * FROM training_knowledge_cards")).rowCount).toBe(
      0,
    );
  });
  it("requires review metadata and permitted, cited sources before approval", async () => {
    const draft = await fixture();
    await expect(
      pool.query(
        "UPDATE training_knowledge_versions SET status='approved' WHERE id=$1",
        [draft.id],
      ),
    ).rejects.toThrow("active sources");
    await db
      .update(sources)
      .set({ reuseStatus: "permitted" })
      .where(eq(sources.id, draft.sourceId));
    await expect(
      pool.query(
        "UPDATE training_knowledge_versions SET status='approved' WHERE id=$1",
        [draft.id],
      ),
    ).rejects.toThrow("training_knowledge_review_required");
    expect((await getPlannerKnowledge(knowledgeQuery)).cards).toEqual([]);
    await approve(draft.id, draft.sourceId);
    expect((await getPlannerKnowledge(knowledgeQuery)).cards[0]).toMatchObject({
      id: draft.id,
      version: 1,
      citations: [{ sourceId: draft.sourceId, locator: "Synthetic section 1" }],
    });
  });
  it("excludes wrong populations, goals, experience, medical-only and missing context", async () => {
    const variants: Partial<KnowledgeContent>[] = [
      {},
      { populations: ["adolescent"] },
      { goals: ["endurance"] },
      { experiences: ["advanced"] },
      { scope: "medical-only" },
      { requiredContextTags: ["supervised"] },
      { topics: ["nutrition"] },
    ];
    for (const [index, patch] of variants.entries()) {
      const row = await fixture(`card-${index}`, patch);
      await approve(row.id, row.sourceId);
    }
    expect(
      (await getPlannerKnowledge(knowledgeQuery)).cards.map((card) => card.cardKey),
    ).toEqual(["card-0"]);
    expect(
      (await getPlannerKnowledge({ ...knowledgeQuery, contextTags: ["pain-reported"] }))
        .cards,
    ).toEqual([]);
  });
  it("rechecks retraction and reuse on every read and never drops only the bad citation", async () => {
    const row = await fixture();
    await approve(row.id, row.sourceId);
    await db
      .update(sources)
      .set({ reuseStatus: "prohibited" })
      .where(eq(sources.id, row.sourceId));
    expect((await getPlannerKnowledge(knowledgeQuery)).cards).toEqual([]);
    await db
      .update(sources)
      .set({ reuseStatus: "permitted", status: "retracted" })
      .where(eq(sources.id, row.sourceId));
    expect((await getPlannerKnowledge(knowledgeQuery)).cards).toEqual([]);
    await expect(
      pool.query("UPDATE training_knowledge_sources SET status='active' WHERE id=$1", [
        row.sourceId,
      ]),
    ).rejects.toThrow("cannot be restored");
  });
  it("retains immutable provenance and permits only one approved version per card", async () => {
    const row = await fixture();
    await approve(row.id, row.sourceId);
    await expect(
      pool.query("UPDATE training_knowledge_versions SET content='{}' WHERE id=$1", [
        row.id,
      ]),
    ).rejects.toThrow("immutable");
    await expect(
      pool.query("DELETE FROM training_knowledge_versions WHERE id=$1", [row.id]),
    ).rejects.toThrow("retained");
    await expect(
      pool.query(
        "UPDATE training_knowledge_citations SET locator='changed' WHERE version_id=$1",
        [row.id],
      ),
    ).rejects.toThrow("immutable");
    await expect(
      pool.query("UPDATE training_knowledge_sources SET title='changed' WHERE id=$1", [
        row.sourceId,
      ]),
    ).rejects.toThrow("immutable");
    const next = await fixture("example", {
      summary: "A corrected synthetic passage.",
    });
    await expect(approve(next.id, next.sourceId)).rejects.toThrow();
    await db.update(versions).set({ status: "retired" }).where(eq(versions.id, row.id));
    expect((await getPlannerKnowledge(knowledgeQuery)).cards).toEqual([]);
    await approve(next.id, next.sourceId);
    expect((await getPlannerKnowledge(knowledgeQuery)).cards[0]?.version).toBe(2);
    await expect(
      pool.query(
        "UPDATE training_knowledge_versions SET status='approved' WHERE id=$1",
        [row.id],
      ),
    ).rejects.toThrow("Retired");
  });
  it("ranks stably and respects whole-card count and serialized character budgets", async () => {
    for (const key of ["z-card", "a-card", "m-card"]) {
      const row = await fixture(key, { summary: knowledgeContent.summary.repeat(3) });
      await approve(row.id, row.sourceId);
    }
    const result = await getPlannerKnowledge({ ...knowledgeQuery, maxCards: 2 });
    expect(result.cards.map((card) => card.cardKey)).toEqual(["a-card", "m-card"]);
    expect(await getPlannerKnowledge({ ...knowledgeQuery, maxCards: 2 })).toEqual(
      result,
    );
    const size = JSON.stringify(result.cards.slice(0, 1)).length;
    expect(
      (await getPlannerKnowledge({ ...knowledgeQuery, maxCharacters: size })).cards,
    ).toHaveLength(1);
    const tiny = await getPlannerKnowledge({ ...knowledgeQuery, maxCharacters: 512 });
    expect(JSON.stringify(tiny.cards).length).toBeLessThanOrEqual(512);
  });
});
