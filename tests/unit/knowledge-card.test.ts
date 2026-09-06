import { describe, expect, it } from "vitest";
import {
  isApplicable,
  knowledgeContentSchema,
  knowledgeDraftSchema,
  knowledgeQuerySchema,
  knowledgeScore,
  knowledgeSourceSchema,
} from "@/lib/knowledge/knowledge-card";
import {
  knowledgeContent,
  knowledgeQuery,
  knowledgeSource,
} from "../fixtures/training-knowledge";

describe("training knowledge contracts", () => {
  it("accepts bounded explicit evidence without treating it as approved", () => {
    expect(knowledgeContentSchema.parse(knowledgeContent)).toEqual(knowledgeContent);
    expect(
      knowledgeContentSchema.safeParse({ ...knowledgeContent, status: "approved" })
        .success,
    ).toBe(false);
    expect(
      knowledgeContentSchema.safeParse({
        ...knowledgeContent,
        summary: "x".repeat(2001),
      }).success,
    ).toBe(false);
    expect(
      knowledgeContentSchema.safeParse({ ...knowledgeContent, schemaVersion: 2 })
        .success,
    ).toBe(false);
  });
  it("rejects credential-bearing and non-web source links", () => {
    for (const url of [
      "https://user:secret@example.org/",
      "javascript:alert(1)",
      "file:///tmp/source",
    ]) {
      expect(knowledgeSourceSchema.safeParse({ ...knowledgeSource, url }).success).toBe(
        false,
      );
    }
    expect(knowledgeSourceSchema.safeParse(knowledgeSource).success).toBe(true);
  });
  it("requires sources and an unambiguous applicability contract", () => {
    expect(
      knowledgeDraftSchema.safeParse({
        cardKey: "example",
        content: knowledgeContent,
        citations: [],
      }).success,
    ).toBe(false);
    expect(
      knowledgeContentSchema.safeParse({
        ...knowledgeContent,
        requiredContextTags: ["pain-reported"],
      }).success,
    ).toBe(false);
    expect(
      knowledgeQuerySchema.safeParse({ ...knowledgeQuery, population: undefined })
        .success,
    ).toBe(false);
    expect(
      knowledgeQuerySchema.safeParse({ ...knowledgeQuery, maxCharacters: 100_000 })
        .success,
    ).toBe(false);
  });
  it("filters all applicability boundaries before ranking", () => {
    const query = knowledgeQuerySchema.parse(knowledgeQuery);
    expect(isApplicable(knowledgeContent, query)).toBe(true);
    for (const patch of [
      { scope: "medical-only" as const },
      { populations: ["adolescent" as const] },
      { experiences: ["advanced" as const] },
      { goals: ["endurance"] },
      { topics: ["nutrition"] },
      { requiredContextTags: ["supervised"] },
    ])
      expect(isApplicable({ ...knowledgeContent, ...patch }, query)).toBe(false);
    expect(
      isApplicable(knowledgeContent, { ...query, contextTags: ["pain-reported"] }),
    ).toBe(false);
    expect(
      isApplicable(
        { ...knowledgeContent, requiredContextTags: ["supervised"] },
        { ...query, contextTags: ["supervised"] },
      ),
    ).toBe(true);
  });
  it("scores lexical and topic matches deterministically, not repeated query spam", () => {
    const query = knowledgeQuerySchema.parse(knowledgeQuery);
    expect(knowledgeScore(knowledgeContent, query)).toBe(11);
    expect(
      knowledgeScore(knowledgeContent, { ...query, query: "practice practice" }),
    ).toBe(11);
  });
});
