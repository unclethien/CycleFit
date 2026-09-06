import type {
  KnowledgeContent,
  KnowledgeQueryInput,
} from "@/lib/knowledge/knowledge-card";

/** Synthetic contract fixtures, not reviewed training evidence or publication inputs. */
export const knowledgeContent: KnowledgeContent = {
  schemaVersion: 1,
  title: "Synthetic practice example",
  summary: "Synthetic passage about consistent practice; not training advice.",
  scope: "fitness",
  topics: ["planning"],
  goals: ["strength"],
  populations: ["adult"],
  experiences: ["beginner"],
  requiredContextTags: [],
  excludedContextTags: ["pain-reported"],
  limitations: "Synthetic fixture, not for publication.",
  uncertainty: "No real efficacy claim is made.",
};

export const knowledgeQuery: KnowledgeQueryInput = {
  population: "adult",
  experience: "beginner",
  goal: "strength",
  contextTags: [],
  topics: ["planning"],
  query: "practice",
};

export const knowledgeSource = {
  key: "synthetic-source",
  title: "Synthetic source",
  url: "https://example.org/source",
  publishedOn: null,
  accessedOn: "2026-09-06",
  reuseNotes: "Test fixture only; not reviewed for publication.",
};
