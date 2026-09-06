import { beforeEach, expect, it, vi } from "vitest";
import {
  findApprovedKnowledgeCandidates,
  MAX_ELIGIBLE_KNOWLEDGE_CARDS,
} from "@/server/repositories/training-knowledge";
import { getPlannerKnowledge } from "@/server/services/planner-knowledge";
import { knowledgeContent, knowledgeQuery } from "../fixtures/training-knowledge";

vi.mock("@/server/repositories/training-knowledge", () => ({
  findApprovedKnowledgeCandidates: vi.fn(),
  MAX_ELIGIBLE_KNOWLEDGE_CARDS: 500,
}));
const read = vi.mocked(findApprovedKnowledgeCandidates);
const row = {
  id: "01936b3c-0000-7000-8000-0000000000e1",
  cardKey: "example",
  version: 1,
  content: knowledgeContent,
  citations: [
    {
      sourceId: "01936b3c-0000-7000-8000-0000000000e2",
      title: "Synthetic source",
      url: "https://example.org/",
      locator: "Section 1",
      status: "active",
      reuseStatus: "permitted",
    },
  ],
};
beforeEach(() => {
  read.mockReset();
});

it("fails closed on a corpus too large for complete ranking", async () => {
  read.mockResolvedValue(
    Array.from({ length: MAX_ELIGIBLE_KNOWLEDGE_CARDS + 1 }, () => row),
  );
  expect(await getPlannerKnowledge(knowledgeQuery)).toMatchObject({
    status: "capacity_exceeded",
    cards: [],
  });
});

it("rejects unknown content versions and malformed or blocked provenance", async () => {
  read.mockResolvedValue([
    {
      ...row,
      content: {
        ...knowledgeContent,
        schemaVersion: 99,
      } as unknown as typeof knowledgeContent,
    },
  ]);
  expect((await getPlannerKnowledge(knowledgeQuery)).cards).toEqual([]);
  for (const citations of [
    [],
    [{ ...row.citations[0], url: "javascript:alert(1)" }],
    [{ ...row.citations[0], status: "retracted" }],
    [...row.citations, { ...row.citations[0], reuseStatus: "pending" }],
  ]) {
    read.mockResolvedValue([{ ...row, citations }]);
    expect((await getPlannerKnowledge(knowledgeQuery)).cards).toEqual([]);
  }
});

it("validates caller input before database IO and propagates database errors distinctly", async () => {
  await expect(
    getPlannerKnowledge({ ...knowledgeQuery, maxCards: 0 }),
  ).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
  read.mockRejectedValue(new Error("database unavailable"));
  await expect(getPlannerKnowledge(knowledgeQuery)).rejects.toThrow(
    "database unavailable",
  );
});

it("ranks relevant terms ahead of key order and keeps complete provenance", async () => {
  read.mockResolvedValue([
    {
      ...row,
      cardKey: "a-card",
      content: {
        ...knowledgeContent,
        title: "Other",
        summary: "Unrelated synthetic statement.",
      },
    },
    { ...row, cardKey: "z-card" },
  ]);
  const result = await getPlannerKnowledge({ ...knowledgeQuery, maxCards: 1 });
  expect(result.cards[0]).toMatchObject({
    cardKey: "z-card",
    limitations: knowledgeContent.limitations,
    uncertainty: knowledgeContent.uncertainty,
  });
  expect(result.cards[0]?.citations).toEqual([
    {
      sourceId: row.citations[0]!.sourceId,
      title: "Synthetic source",
      url: "https://example.org/",
      locator: "Section 1",
    },
  ]);
});
