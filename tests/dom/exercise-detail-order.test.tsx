import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ExerciseDetailView } from "@/features/exercises/exercise-detail";
import type { ExerciseDetail } from "@/server/repositories/exercises";

/**
 * An exercise page answers "what does it look like and what does it work"
 * before anything else; the catalogue's taxonomy is there for whoever asks,
 * folded under Details.
 */

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

// The toggle is a client island with its own request; its place is what matters.
vi.mock("@/features/exercises/exercise-preference-toggle", () => ({
  ExercisePreferenceToggle: () => <div data-testid="preference-toggle" />,
}));

function exercise(): ExerciseDetail {
  return {
    id: "01936b3c-0000-7000-8000-0000000000b1",
    slug: "barbell-bench-press",
    name: "Barbell Bench Press",
    description: null,
    modality: "strength",
    laterality: "bilateral",
    difficulty: "beginner",
    mechanics: "compound",
    category: "Bodybuilding",
    bodyRegion: "Upper Body",
    posture: "Supine",
    loadType: "Barbell",
    forceType: "Push",
    active: true,
    custom: false,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    muscles: [{ name: "Chest", slug: "chest", role: "target", region: "Chest" }],
    equipment: [{ name: "Barbell", slug: "barbell", role: "primary", quantity: 1 }],
    movementPatterns: [],
    planes: [],
    aliases: [],
    media: [
      {
        kind: "gif",
        externalUrl: null,
        storagePath: "media/bench.gif",
        attribution: "Demo credit",
        license: null,
        position: 0,
      },
    ],
    variants: [],
    source: null,
  };
}

const preference = { favorite: false, disliked: false };

describe("an exercise's page", () => {
  it("opens with the demo and then the muscles worked", () => {
    render(<ExerciseDetailView exercise={exercise()} preference={preference} />);

    const order = [
      screen.getByTestId("detail-animation"),
      screen.getByTestId("detail-muscles"),
      screen.getByTestId("preference-toggle"),
      screen.getByTestId("detail-facts"),
    ];
    for (const [index, element] of order.slice(1).entries()) {
      const before = order[index]!;
      expect(
        before.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it("keeps the nine taxonomy rows under a Details disclosure, closed", () => {
    render(<ExerciseDetailView exercise={exercise()} preference={preference} />);

    const facts = screen.getByTestId("detail-facts") as HTMLDetailsElement;
    expect(facts.tagName).toBe("DETAILS");
    expect(facts.open).toBe(false);
    expect(facts.querySelector("summary")?.textContent).toBe("Details");
    for (const label of [
      "Modality",
      "Difficulty",
      "Mechanics",
      "Laterality",
      "Category",
      "Body region",
      "Posture",
      "Load type",
      "Force type",
    ]) {
      expect(facts.textContent).toContain(label);
    }
  });
});
