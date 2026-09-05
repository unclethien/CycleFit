import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CustomExerciseForm } from "@/features/exercises/custom-exercise-form";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { createCustomExerciseSchema } from "@/lib/exercises/custom-exercise";
import type { ExerciseTaxonomy } from "@/server/repositories/taxonomy";

/**
 * The client half of FRONTEND_DATA_ARCHITECTURE.md §8's "form validation
 * parity": "a shared Zod schema rejects the same invalid input on both the RHF
 * client form and the Route Handler (single source of schema truth, tested
 * from both sides)". The server side is tests/integration/exercise-create.ts
 * plus the Route Handler's own `parseJsonBody`.
 *
 * The parity claim is only worth something if both sides really are the same
 * object, so the last test asserts the schema itself rejects what the form
 * refused — a second, drifting client copy would pass every test above it.
 */

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/library/new",
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const TAXONOMY: ExerciseTaxonomy = {
  muscles: [
    { id: "m1", name: "Chest", slug: "chest", region: "Chest", parentId: null },
    {
      id: "m2",
      name: "Quadriceps",
      slug: "quadriceps",
      region: "Legs",
      parentId: null,
    },
  ],
  equipment: [{ id: "e1", name: "Sled", slug: "sled" }],
  movementPatterns: [],
  categories: [],
  bodyRegions: [],
};

let posted: { url: string; body: unknown }[] = [];
let respondWith: () => Response = () =>
  new Response(JSON.stringify({ slug: "sled-push-intervals", id: "id-1" }), {
    status: 201,
    headers: { "content-type": "application/json" },
  });

function renderForm(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <CustomExerciseForm taxonomy={TAXONOMY} />
      <Sheets />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  posted = [];
  router.push.mockClear();
  resetUi();

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      posted.push({
        url,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return Promise.resolve(respondWith());
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  respondWith = () =>
    new Response(JSON.stringify({ slug: "sled-push-intervals", id: "id-1" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
});

describe("custom exercise form", () => {
  it("refuses to submit an exercise with no name", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByTestId("pick-muscle-chest"));
    await user.click(screen.getByTestId("create-exercise"));

    expect(await screen.findByTestId("name-error")).toBeDefined();
    // The point is not the message — it is that nothing was sent.
    expect(posted).toHaveLength(0);
  });

  it("refuses to submit an exercise with no muscle", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.type(screen.getByTestId("exercise-name-input"), "Sled Push Intervals");
    await user.click(screen.getByTestId("create-exercise"));

    // An exercise with no muscle attached is invisible to every muscle filter
    // in the library — created, then never findable again.
    expect(await screen.findByTestId("muscle-error")).toBeDefined();
    expect(posted).toHaveLength(0);
  });

  it("posts a modality the workbook cannot produce, which is why it exists", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.type(screen.getByTestId("exercise-name-input"), "Sled Push Intervals");
    await user.click(screen.getByTestId("modality"));
    await user.click(screen.getByTestId("pick-modality-cardio"));
    await user.click(screen.getByTestId("pick-muscle-quadriceps"));
    await user.click(screen.getByTestId("pick-equipment-sled"));
    await user.click(screen.getByTestId("create-exercise"));

    await waitFor(() => {
      expect(posted).toHaveLength(1);
    });

    expect(posted[0]?.url).toBe("/api/exercises");
    expect(posted[0]?.body).toEqual({
      name: "Sled Push Intervals",
      modality: "cardio",
      muscleSlugs: ["quadriceps"],
      equipmentSlugs: ["sled"],
    });
  });

  it("sends each muscle once when a chip is clicked twice", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.type(screen.getByTestId("exercise-name-input"), "Double Tap");
    await user.click(screen.getByTestId("pick-muscle-chest"));
    await user.click(screen.getByTestId("pick-muscle-chest"));
    await user.click(screen.getByTestId("pick-muscle-chest"));
    await user.click(screen.getByTestId("create-exercise"));

    await waitFor(() => {
      expect(posted).toHaveLength(1);
    });

    // The join table is keyed on (exercise, muscle, role): a repeat would be a
    // primary-key violation, not a harmless duplicate.
    expect(posted[0]?.body).toMatchObject({ muscleSlugs: ["chest"] });
  });

  it("navigates to the new exercise once the server confirms it", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.type(screen.getByTestId("exercise-name-input"), "Sled Push Intervals");
    await user.click(screen.getByTestId("pick-muscle-quadriceps"));
    await user.click(screen.getByTestId("create-exercise"));

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith("/library/sled-push-intervals");
    });
  });

  it("shows the server's message when the name is already taken", async () => {
    respondWith = () =>
      new Response(
        JSON.stringify({
          error: {
            code: "conflict",
            message: "An exercise with that name already exists.",
          },
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      );

    const user = userEvent.setup();
    renderForm();

    await user.type(screen.getByTestId("exercise-name-input"), "Barbell Squat");
    await user.click(screen.getByTestId("pick-muscle-quadriceps"));
    await user.click(screen.getByTestId("create-exercise"));

    expect(await screen.findByTestId("submit-error")).toHaveProperty(
      "textContent",
      "An exercise with that name already exists.",
    );
    // A rejected create must not look like a successful one.
    expect(router.push).not.toHaveBeenCalled();
  });

  it("rejects on the schema itself what the form refused, from the server's side", () => {
    // Parity: the Route Handler runs this exact object on the same input.
    const noMuscle = createCustomExerciseSchema.safeParse({
      name: "Sled Push Intervals",
      modality: "cardio",
      muscleSlugs: [],
      equipmentSlugs: [],
    });
    expect(noMuscle.success).toBe(false);

    const noName = createCustomExerciseSchema.safeParse({
      name: "   ",
      modality: "cardio",
      muscleSlugs: ["quadriceps"],
      equipmentSlugs: [],
    });
    expect(noName.success).toBe(false);

    const badModality = createCustomExerciseSchema.safeParse({
      name: "Sled Push Intervals",
      // Not one of the six enum values — a hand-rolled request, not the form.
      modality: "plyometric",
      muscleSlugs: ["quadriceps"],
      equipmentSlugs: [],
    });
    expect(badModality.success).toBe(false);
  });
});
