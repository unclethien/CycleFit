import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  MAX_KNOWLEDGE_PACKET_BYTES,
  knowledgePublicationSchema,
  publicationBlockers,
} from "@/lib/knowledge/knowledge-publication";
import {
  parsePublicationArguments,
  readKnowledgePublication,
} from "@/server/knowledge/knowledge-publication-input";
import { knowledgeFingerprint } from "@/server/knowledge/knowledge-fingerprint";
import { publicationPacket } from "../fixtures/knowledge-publication";

const dirs: string[] = [];
async function file(contents: string | Buffer) {
  const dir = await mkdtemp(join(tmpdir(), "cyclefit-publication-unit-"));
  dirs.push(dir);
  const path = join(dir, "packet.json");
  await writeFile(path, contents);
  return path;
}
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("knowledge publication inputs", () => {
  it("defaults to preview and requires explicit publication plus backup acknowledgement", () => {
    expect(parsePublicationArguments(["--file", "packet.json"])).toEqual({
      file: "packet.json",
      mode: "dry-run",
      backupConfirmed: false,
    });
    expect(
      parsePublicationArguments([
        "--file",
        "packet.json",
        "--publish",
        "--backup-confirmed",
      ]).mode,
    ).toBe("publish");
  });
  it.each([
    [],
    ["--file"],
    ["--file", "x", "--publish"],
    ["--file", "x", "--backup-confirmed"],
    ["--file", "x", "--dry-run", "--publish"],
    ["--file", "x", "--file", "y"],
    ["--file", "x", "--dry-run", "--dry-run"],
    ["--file", "x", "--unknown"],
    ["--file", "--publish"],
    ["--file", "x", "--publish", "--backup-confirmed", "--backup-confirmed"],
  ])("rejects ambiguous or unsafe arguments: %j", (...args) => {
    expect(() => parsePublicationArguments(args as string[])).toThrow();
  });
  it("accepts a valid portable packet and preserves pending review as a blocker", () => {
    const packet = publicationPacket();
    expect(knowledgePublicationSchema.parse(packet)).toEqual(packet);
    expect(publicationBlockers(packet, new Date())).toEqual([]);
    packet.cards[0]!.review = null;
    packet.sources[0]!.reuseStatus = "pending";
    expect(
      publicationBlockers(knowledgePublicationSchema.parse(packet), new Date()),
    ).toEqual([
      "sources.0.reuseStatus: explicit permitted reuse required",
      "cards.0.review: qualified review required",
    ]);
  });
  it("rejects future review without exposing reviewer text", () => {
    const packet = publicationPacket();
    packet.cards[0]!.review!.reviewedAt = "2099-01-01T00:00:00Z";
    expect(publicationBlockers(packet, new Date()).join()).toContain(
      "future review forbidden",
    );
    packet.cards[0]!.review!.reviewedBy = " ";
    expect(knowledgePublicationSchema.safeParse(packet).success).toBe(false);
  });
  it("rejects unknown keys, duplicate identities, dangling or repeated citations and unreferenced sources", () => {
    const packet = publicationPacket();
    expect(
      knowledgePublicationSchema.safeParse({ ...packet, approved: true }).success,
    ).toBe(false);
    expect(
      knowledgePublicationSchema.safeParse({
        ...packet,
        sources: [...packet.sources, ...packet.sources],
      }).success,
    ).toBe(false);
    expect(
      knowledgePublicationSchema.safeParse({
        ...packet,
        cards: [...packet.cards, ...packet.cards],
      }).success,
    ).toBe(false);
    const card = packet.cards[0]!;
    expect(
      knowledgePublicationSchema.safeParse({
        ...packet,
        cards: [{ ...card, citations: [...card.citations, ...card.citations] }],
      }).success,
    ).toBe(false);
    expect(
      knowledgePublicationSchema.safeParse({
        ...packet,
        sources: [{ ...packet.sources[0]!, key: "different" }],
      }).success,
    ).toBe(false);
    expect(
      knowledgePublicationSchema.safeParse({
        ...packet,
        sources: [...packet.sources, { ...packet.sources[0]!, key: "unused" }],
      }).success,
    ).toBe(false);
  });
  it("bounds counts, version expectations and source credentials", () => {
    const packet = publicationPacket();
    expect(knowledgePublicationSchema.safeParse({ ...packet, cards: [] }).success).toBe(
      false,
    );
    expect(
      knowledgePublicationSchema.safeParse({
        ...packet,
        cards: Array.from({ length: 51 }, (_, i) => ({
          ...packet.cards[0]!,
          cardKey: `card-${i}`,
        })),
      }).success,
    ).toBe(false);
    expect(
      knowledgePublicationSchema.safeParse({
        ...packet,
        sources: Array.from({ length: 101 }, (_, i) => ({
          ...packet.sources[0]!,
          key: `source-${i}`,
        })),
      }).success,
    ).toBe(false);
    packet.cards[0]!.supersedesVersion = 0;
    expect(knowledgePublicationSchema.safeParse(packet).success).toBe(false);
    packet.cards[0]!.supersedesVersion = null;
    packet.sources[0]!.url = "https://user:password@example.org/";
    expect(knowledgePublicationSchema.safeParse(packet).success).toBe(false);
  });
  it("shares citation-order-independent fingerprints with candidate writers", () => {
    const refs = [
      { sourceId: "b", locator: "B" },
      { sourceId: "a", locator: "A" },
    ];
    const content = publicationPacket().cards[0]!.content;
    expect(knowledgeFingerprint({ content, citations: refs })).toBe(
      knowledgeFingerprint({ content, citations: [...refs].reverse() }),
    );
    expect(knowledgeFingerprint({ content, citations: refs })).not.toBe(
      knowledgeFingerprint({
        content: { ...content, title: "Changed" },
        citations: refs,
      }),
    );
  });
  it("reads a bounded regular file and rejects malformed, oversized, missing and non-file input", async () => {
    const packet = publicationPacket();
    const path = await file(JSON.stringify(packet));
    expect(await readKnowledgePublication(path)).toEqual(packet);
    const invalidUtf8 = Buffer.from(JSON.stringify(packet));
    invalidUtf8[invalidUtf8.indexOf("Synthetic")] = 0xff;
    await expect(readKnowledgePublication(await file(invalidUtf8))).rejects.toThrow();
    await expect(readKnowledgePublication(await file("{broken"))).rejects.toThrow();
    await expect(
      readKnowledgePublication(
        await file(Buffer.alloc(MAX_KNOWLEDGE_PACKET_BYTES + 1)),
      ),
    ).rejects.toThrow("1 MiB");
    await expect(readKnowledgePublication(dirs[0]!)).rejects.toThrow();
    await expect(readKnowledgePublication(join(dirs[0]!, "missing"))).rejects.toThrow();
  });
  it("native Node CLI supports help without app environment and redacts input errors", async () => {
    const run = (args: string[]) =>
      spawnSync(process.execPath, ["scripts/publish-training-knowledge.ts", ...args], {
        encoding: "utf8",
        timeout: 10_000,
        env: { PATH: process.env.PATH, DATABASE_URL: "", NODE_ENV: "test" },
      });
    expect(run(["--help"])).toMatchObject({ status: 0, stderr: "" });
    expect(run(["--file", "x", "--publish"]).status).toBe(1);
    const secretMarker = "PRIVATE-TEST-MARKER";
    const invalid = run(["--file", await file(`{${secretMarker}`)]);
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).not.toContain(secretMarker);
    const packet = publicationPacket();
    packet.cards[0]!.review = null;
    const blocked = run(["--file", await file(JSON.stringify(packet))]);
    expect(blocked.stderr).toContain("qualified review required");
    expect(blocked.stderr).not.toContain("DATABASE_URL");
    const noDatabase = run(["--file", await file(JSON.stringify(publicationPacket()))]);
    expect(noDatabase.stderr).toContain("DATABASE_URL is required");
    // Five Node processes, each allowed ten seconds: the default five for the
    // whole test is less than one slow start on a busy CI runner.
  }, 60_000);
});
