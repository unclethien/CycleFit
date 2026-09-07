import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { pool } from "@/server/db/client";
import { publishTrainingKnowledge } from "@/server/knowledge/publish-training-knowledge";
import {
  createKnowledgeDraft,
  createKnowledgeSource,
} from "@/server/repositories/training-knowledge";
import { getPlannerKnowledge } from "@/server/services/planner-knowledge";
import { publicationPacket } from "../fixtures/knowledge-publication";
import { knowledgeQuery, knowledgeSource } from "../fixtures/training-knowledge";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const database = drizzle(pool);
const publish = { mode: "publish", backupConfirmed: true } as const;
const dryRun = { mode: "dry-run" } as const;
const tables = [
  "training_knowledge_sources",
  "training_knowledge_cards",
  "training_knowledge_versions",
  "training_knowledge_citations",
];
async function snapshot() {
  return Promise.all(
    tables.map(
      async (table) =>
        (
          await pool.query(
            `SELECT row_to_json(t) AS row FROM ${table} t ORDER BY row_to_json(t)::text`,
          )
        ).rows,
    ),
  );
}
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

describe("maintenance knowledge publication", () => {
  it("previews a new corpus without inserting anything, then publishes an identical action plan", async () => {
    const packet = publicationPacket();
    const before = await snapshot();
    const preview = await publishTrainingKnowledge(database, packet, dryRun);
    expect(preview).toMatchObject({
      mode: "dry-run",
      sources: [{ action: "create-permitted" }],
      cards: [{ version: 1, action: "create-and-approve", retiresVersion: null }],
    });
    expect(await snapshot()).toEqual(before);
    const result = await publishTrainingKnowledge(database, packet, publish);
    expect({ ...result, mode: "dry-run" }).toEqual(preview);
    expect((await getPlannerKnowledge(knowledgeQuery)).cards).toHaveLength(1);
  });
  it("is idempotent for concurrent identical imports and never rewrites approval", async () => {
    const packet = publicationPacket();
    const results = await Promise.all([
      publishTrainingKnowledge(database, packet, publish),
      publishTrainingKnowledge(database, packet, publish),
    ]);
    expect(
      results
        .flatMap((result) => result.cards)
        .map((row) => row.action)
        .sort(),
    ).toEqual(["create-and-approve", "unchanged"]);
    const before = await snapshot();
    expect(
      (await publishTrainingKnowledge(database, packet, dryRun)).cards[0]?.action,
    ).toBe("unchanged");
    await publishTrainingKnowledge(database, packet, publish);
    expect(await snapshot()).toEqual(before);
    packet.cards[0]!.review!.reviewedBy = "A different synthetic reviewer";
    await expect(publishTrainingKnowledge(database, packet, publish)).rejects.toThrow(
      "metadata differs",
    );
    expect(await snapshot()).toEqual(before);
  });
  it("approves the exact existing candidate without allocating another version", async () => {
    const packet = publicationPacket();
    const sourceId = await createKnowledgeSource(knowledgeSource);
    const card = packet.cards[0]!;
    const draft = await createKnowledgeDraft({
      cardKey: card.cardKey,
      content: card.content,
      citations: [{ sourceId, locator: card.citations[0]!.locator }],
    });
    const before = await snapshot();
    expect(
      (await publishTrainingKnowledge(database, packet, dryRun)).cards[0],
    ).toMatchObject({ action: "approve-draft", version: 1 });
    expect(await snapshot()).toEqual(before);
    await publishTrainingKnowledge(database, packet, publish);
    const retrieved = (await getPlannerKnowledge(knowledgeQuery)).cards[0];
    expect(retrieved).toMatchObject({ id: draft.id, version: 1 });
    expect(
      (await pool.query("SELECT count(*)::int AS n FROM training_knowledge_versions"))
        .rows[0].n,
    ).toBe(1);
  });
  it("preserves candidate deduplication when citation input order differs", async () => {
    const packet = publicationPacket();
    packet.sources.push({ ...packet.sources[0]!, key: "second-source" });
    packet.cards[0]!.citations.push({
      sourceKey: "second-source",
      locator: "Second section",
    });
    await publishTrainingKnowledge(database, packet, publish);
    const before = await snapshot();
    packet.sources.reverse();
    packet.cards[0]!.citations.reverse();
    expect(
      (await publishTrainingKnowledge(database, packet, publish)).cards[0]?.action,
    ).toBe("unchanged");
    expect(await snapshot()).toEqual(before);
  });
  it("reuses legacy candidates with uppercase UUID fingerprints without rewriting hashes", async () => {
    const packet = publicationPacket();
    const sourceId = "01990000-aaaa-7000-8000-aaaaaaaaaaaa";
    const source = packet.sources[0]!;
    await pool.query(
      "INSERT INTO training_knowledge_sources (id, key, title, url, published_on, accessed_on, reuse_notes) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [
        sourceId,
        source.key,
        source.title,
        source.url,
        source.publishedOn,
        source.accessedOn,
        source.reuseNotes,
      ],
    );
    const card = packet.cards[0]!;
    const draft = await createKnowledgeDraft({
      cardKey: card.cardKey,
      content: card.content,
      citations: [
        { sourceId: sourceId.toUpperCase(), locator: card.citations[0]!.locator },
      ],
    });
    const original = (
      await pool.query(
        "SELECT content_hash FROM training_knowledge_versions WHERE id = $1",
        [draft.id],
      )
    ).rows[0];
    expect(
      (await publishTrainingKnowledge(database, packet, dryRun)).cards[0],
    ).toMatchObject({ action: "approve-draft", version: 1 });
    await publishTrainingKnowledge(database, packet, publish);
    expect(
      (await pool.query("SELECT id, content_hash FROM training_knowledge_versions"))
        .rows,
    ).toEqual([{ id: draft.id, ...original }]);
    expect(
      (await publishTrainingKnowledge(database, packet, publish)).cards[0]?.action,
    ).toBe("unchanged");
  });
  it("serializes publication with ordinary candidate ingestion", async () => {
    const packet = publicationPacket();
    const sourceId = await createKnowledgeSource(knowledgeSource);
    const card = packet.cards[0]!;
    await Promise.all([
      createKnowledgeDraft({
        cardKey: card.cardKey,
        content: card.content,
        citations: [{ sourceId, locator: card.citations[0]!.locator }],
      }),
      publishTrainingKnowledge(database, packet, publish),
    ]);
    expect(
      (await pool.query("SELECT version, status FROM training_knowledge_versions"))
        .rows,
    ).toEqual([{ version: 1, status: "approved" }]);
  });
  it("allows read-only preview during another writer and fails closed on publication lock timeout", async () => {
    const before = await snapshot();
    const writer = await pool.connect();
    try {
      await writer.query("BEGIN");
      await writer.query("LOCK TABLE training_knowledge_sources IN ROW EXCLUSIVE MODE");
      expect(
        (await publishTrainingKnowledge(database, publicationPacket(), dryRun)).mode,
      ).toBe("dry-run");
      await expect(
        publishTrainingKnowledge(database, publicationPacket(), publish),
      ).rejects.toThrow();
    } finally {
      await writer.query("ROLLBACK");
      writer.release();
    }
    expect(await snapshot()).toEqual(before);
  }, 15_000);
  it("rejects missing or future reviews and missing backup acknowledgement without writes", async () => {
    const packet = publicationPacket();
    const before = await snapshot();
    await expect(
      publishTrainingKnowledge(database, packet, {
        mode: "publish",
        backupConfirmed: false,
      } as unknown as typeof publish),
    ).rejects.toThrow("backup");
    packet.cards[0]!.review!.reviewedAt = "2099-01-01T00:00:00Z";
    await expect(publishTrainingKnowledge(database, packet, publish)).rejects.toThrow(
      "future review",
    );
    packet.cards[0]!.review = null;
    await expect(publishTrainingKnowledge(database, packet, dryRun)).rejects.toThrow(
      "qualified review",
    );
    expect(await snapshot()).toEqual(before);
  });
  it("rejects pending reuse, conflicting metadata, retracted and prohibited sources", async () => {
    const packet = publicationPacket();
    packet.sources[0]!.reuseStatus = "pending";
    await expect(publishTrainingKnowledge(database, packet, publish)).rejects.toThrow(
      "permitted reuse",
    );
    packet.sources[0]!.reuseStatus = "permitted";
    const id = await createKnowledgeSource(knowledgeSource);
    const before = await snapshot();
    packet.sources[0]!.title = "Conflicting title";
    await expect(publishTrainingKnowledge(database, packet, publish)).rejects.toThrow(
      "metadata conflict",
    );
    expect(await snapshot()).toEqual(before);
    packet.sources[0]!.title = knowledgeSource.title;
    await pool.query(
      "UPDATE training_knowledge_sources SET reuse_status='prohibited' WHERE id=$1",
      [id],
    );
    await expect(publishTrainingKnowledge(database, packet, publish)).rejects.toThrow(
      "implicitly unblocked",
    );
    await pool.query(
      "UPDATE training_knowledge_sources SET reuse_status='permitted', status='retracted' WHERE id=$1",
      [id],
    );
    await expect(publishTrainingKnowledge(database, packet, dryRun)).rejects.toThrow(
      "implicitly unblocked",
    );
  });
  it("replaces only an explicitly expected approved version and retains retired provenance", async () => {
    const packet = publicationPacket();
    await publishTrainingKnowledge(database, packet, publish);
    const changed = publicationPacket();
    changed.cards[0]!.content.summary =
      "Corrected synthetic fixture; no real guidance.";
    const before = await snapshot();
    await expect(publishTrainingKnowledge(database, changed, publish)).rejects.toThrow(
      "Stale supersedesVersion",
    );
    expect(await snapshot()).toEqual(before);
    changed.cards[0]!.supersedesVersion = 1;
    expect(
      (await publishTrainingKnowledge(database, changed, dryRun)).cards[0],
    ).toMatchObject({ version: 2, retiresVersion: 1 });
    expect(await snapshot()).toEqual(before);
    await publishTrainingKnowledge(database, changed, publish);
    expect(
      (
        await pool.query(
          "SELECT version,status FROM training_knowledge_versions ORDER BY version",
        )
      ).rows,
    ).toEqual([
      { version: 1, status: "retired" },
      { version: 2, status: "approved" },
    ]);
    expect((await getPlannerKnowledge(knowledgeQuery)).cards[0]?.version).toBe(2);
    await expect(publishTrainingKnowledge(database, packet, publish)).rejects.toThrow(
      "Retired versions",
    );
    await expect(
      pool.query("DELETE FROM training_knowledge_versions WHERE version=1"),
    ).rejects.toThrow("retained");
  });
  it("rejects competing stale replacements atomically", async () => {
    await publishTrainingKnowledge(database, publicationPacket(), publish);
    const a = publicationPacket();
    a.cards[0]!.supersedesVersion = 1;
    a.cards[0]!.content.summary = "Replacement A, synthetic.";
    const b = publicationPacket();
    b.cards[0]!.supersedesVersion = 1;
    b.cards[0]!.content.summary = "Replacement B, synthetic.";
    const results = await Promise.allSettled([
      publishTrainingKnowledge(database, a, publish),
      publishTrainingKnowledge(database, b, publish),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(
      (await pool.query("SELECT count(*)::int AS n FROM training_knowledge_versions"))
        .rows[0].n,
    ).toBe(2);
  });
  it("rolls back earlier source creation, approval and retirement when a later card fails", async () => {
    const initial = publicationPacket();
    initial.cards[0]!.cardKey = "a-card";
    initial.cards.push({ ...structuredClone(initial.cards[0]!), cardKey: "z-card" });
    await publishTrainingKnowledge(database, initial, publish);
    const before = await snapshot();
    const batch = structuredClone(initial);
    batch.sources.push({ ...batch.sources[0]!, key: "new-source" });
    batch.cards[0]!.supersedesVersion = 1;
    batch.cards[0]!.content.summary = "New synthetic version.";
    batch.cards[0]!.citations.push({ sourceKey: "new-source", locator: "New section" });
    batch.cards[1]!.content.summary = "Stale later card.";
    await expect(publishTrainingKnowledge(database, batch, publish)).rejects.toThrow(
      "Stale supersedesVersion",
    );
    expect(await snapshot()).toEqual(before);
  });
  it("refuses an older draft and a draft whose citations no longer match its fingerprint", async () => {
    const packet = publicationPacket();
    const id = await createKnowledgeSource(knowledgeSource);
    const card = packet.cards[0]!;
    const draft = await createKnowledgeDraft({
      cardKey: card.cardKey,
      content: card.content,
      citations: [{ sourceId: id, locator: card.citations[0]!.locator }],
    });
    const newer = publicationPacket();
    newer.cards[0]!.content.summary = "Newer synthetic draft.";
    await publishTrainingKnowledge(database, newer, publish);
    packet.cards[0]!.supersedesVersion = 2;
    await expect(publishTrainingKnowledge(database, packet, publish)).rejects.toThrow(
      "older draft",
    );
    const extra = await createKnowledgeSource({
      ...knowledgeSource,
      key: "extra-source",
    });
    await pool.query(
      "INSERT INTO training_knowledge_citations(version_id,source_id,locator) VALUES($1,$2,'Extra')",
      [draft.id, extra],
    );
    await expect(publishTrainingKnowledge(database, packet, publish)).rejects.toThrow(
      "provenance does not match",
    );
  });
  it("runs the actual Node CLI in default dry-run and explicit publish modes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cyclefit-publication-cli-"));
    try {
      const path = join(dir, "packet.json");
      await writeFile(path, JSON.stringify(publicationPacket()));
      const run = (args: string[]) =>
        promisify(execFile)(
          process.execPath,
          ["scripts/publish-training-knowledge.ts", "--file", path, ...args],
          {
            env: {
              PATH: process.env.PATH,
              DATABASE_URL: process.env.DATABASE_URL,
              NODE_ENV: "test",
            },
            timeout: 15_000,
          },
        );
      const before = await snapshot();
      const preview = await run([]);
      expect(JSON.parse(preview.stdout).mode).toBe("dry-run");
      expect(preview.stderr).toBe("");
      expect(preview.stdout).not.toContain("Synthetic reviewer");
      expect(await snapshot()).toEqual(before);
      expect(
        JSON.parse((await run(["--publish", "--backup-confirmed"])).stdout).cards[0]
          .action,
      ).toBe("create-and-approve");
      expect(
        JSON.parse((await run(["--publish", "--backup-confirmed"])).stdout).cards[0]
          .action,
      ).toBe("unchanged");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
