import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CustomExerciseForm } from "@/features/exercises/custom-exercise-form";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { createCustomExerciseSchema } from "@/lib/exercises/custom-exercise";
import { importReturnHref, type ImportReturnContext } from "@/lib/imports/client";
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
 *
 * Opened from an import, the form is the same form with a different way out:
 * back, cancel and a created exercise all lead to the run it came from, built
 * from the run id and the name alone. Creating is still only creating — the
 * import is answered on the import screen, by the person, afterwards.
 */

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/library/new",
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const RUN_ID = "01936b3c-0000-7000-8000-0000000e0001";
const CREATED_ID = "01936b3c-0000-7000-8000-0000000e0005";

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

function renderForm(importReturn: ImportReturnContext | null = null): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <CustomExerciseForm taxonomy={TAXONOMY} importReturn={importReturn} />
      <Sheets />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  posted = [];
  router.push.mockClear();
  router.replace.mockClear();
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

/** Every heading level on the page, in reading order. */
function outline(): number[] {
  return screen.getAllByRole("heading").map((heading) => Number(heading.tagName[1]));
}

/** No level is skipped on the way down: each heading is at most one deeper than the last. */
function hasNoGap(levels: number[]): boolean {
  return levels.every((level, index) => index === 0 || level <= levels[index - 1]! + 1);
}

describe("custom exercise form", () => {
  it("has no gap in its heading outline: the pick lists sit directly under the title", () => {
    renderForm();

    const levels = outline();
    expect(levels[0]).toBe(1);
    expect(levels.length).toBeGreaterThan(1);
    expect(hasNoGap(levels)).toBe(true);
  });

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

  it("shows the missing muscle at the muscle field and moves focus there", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.type(screen.getByTestId("exercise-name-input"), "Sled Push Intervals");
    await user.click(screen.getByTestId("create-exercise"));

    const error = await screen.findByTestId("muscle-error");
    const field = screen.getByTestId("muscle-field");
    // Before the pills, where the eye lands, not below a list of fifty muscles.
    expect(
      error.compareDocumentPosition(screen.getByTestId("muscle-chips")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute("aria-describedby")).toBe(error.id);
  });

  it("moves focus to the muscle field only once its message is there to be read", async () => {
    const user = userEvent.setup();
    renderForm();

    // A screen reader announces the field as focus lands: the message has to
    // be on the page and tied to the field by then, not a render later.
    const field = screen.getByTestId("muscle-field");
    const atFocus: { describedBy: string | null; message: string | null }[] = [];
    field.addEventListener("focus", () => {
      const id = field.getAttribute("aria-describedby");
      atFocus.push({
        describedBy: id,
        message:
          id === null ? null : (document.getElementById(id)?.textContent ?? null),
      });
    });

    await user.type(screen.getByTestId("exercise-name-input"), "Sled Push Intervals");
    await user.click(screen.getByTestId("create-exercise"));
    await screen.findByTestId("muscle-error");

    expect(atFocus).toHaveLength(1);
    expect(atFocus[0]?.describedBy).not.toBeNull();
    expect(atFocus[0]?.message).toBe(screen.getByTestId("muscle-error").textContent);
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
      assisted: false,
    });
  });

  it("offers the Assisted switch for a strength or bodyweight exercise only", async () => {
    const user = userEvent.setup();
    renderForm();

    // Strength is the form's default measure.
    expect(screen.getByTestId("assisted-switch")).toBeDefined();

    await user.click(screen.getByTestId("modality"));
    await user.click(screen.getByTestId("pick-modality-bodyweight"));
    expect(screen.getByTestId("assisted-switch")).toBeDefined();

    for (const modality of ["timed", "distance", "cardio", "isometric"]) {
      await user.click(screen.getByTestId("modality"));
      await user.click(screen.getByTestId(`pick-modality-${modality}`));
      expect(screen.queryByTestId("assisted-switch")).toBeNull();
    }
  });

  it("posts assisted once the switch is on", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.type(screen.getByTestId("exercise-name-input"), "Band Assisted Dip");
    await user.click(screen.getByTestId("assisted-switch"));
    expect(screen.getByTestId("assisted-switch").getAttribute("aria-checked")).toBe(
      "true",
    );
    await user.click(screen.getByTestId("pick-muscle-chest"));
    await user.click(screen.getByTestId("create-exercise"));

    await waitFor(() => {
      expect(posted).toHaveLength(1);
    });
    expect(posted[0]?.body).toMatchObject({ modality: "strength", assisted: true });
  });

  it("sends assisted false after the exercise is switched to a measure that cannot be assisted", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.type(screen.getByTestId("exercise-name-input"), "Sled Drag");
    await user.click(screen.getByTestId("assisted-switch"));
    await user.click(screen.getByTestId("modality"));
    await user.click(screen.getByTestId("pick-modality-distance"));
    await user.click(screen.getByTestId("pick-muscle-chest"));
    await user.click(screen.getByTestId("create-exercise"));

    await waitFor(() => {
      expect(posted).toHaveLength(1);
    });
    // A switch left on would be refused by the server, so it must not travel.
    expect(posted[0]?.body).toMatchObject({ modality: "distance", assisted: false });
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

    const assistedCardio = createCustomExerciseSchema.safeParse({
      name: "Sled Push Intervals",
      modality: "cardio",
      muscleSlugs: ["quadriceps"],
      equipmentSlugs: [],
      assisted: true,
    });
    expect(assistedCardio.success).toBe(false);

    const assistedStrength = createCustomExerciseSchema.safeParse({
      name: "Band Assisted Dip",
      modality: "strength",
      muscleSlugs: ["chest"],
      equipmentSlugs: [],
      assisted: true,
    });
    expect(assistedStrength.success).toBe(true);
  });
});

describe("opened from an import", () => {
  const context: ImportReturnContext = {
    runId: RUN_ID,
    sourceName: "Cable Woodchopper Pro",
  };

  it("keeps the library's own way out when it was not", () => {
    renderForm();

    expect(screen.getByTestId("new-exercise-back").getAttribute("href")).toBe(
      "/library",
    );
    expect(screen.queryByTestId("new-exercise-cancel")).toBeNull();
    expect(screen.queryByTestId("new-exercise-import-note")).toBeNull();
    expect((screen.getByTestId("exercise-name-input") as HTMLInputElement).value).toBe(
      "",
    );
  });

  it("says which name it is for, and starts from that name", () => {
    renderForm(context);

    expect(screen.getByTestId("new-exercise-import-note").textContent).toBe(
      "For \u201cCable Woodchopper Pro\u201d from your import",
    );
    expect((screen.getByTestId("exercise-name-input") as HTMLInputElement).value).toBe(
      "Cable Woodchopper Pro",
    );
  });

  it("goes back and cancels to the run it came from", () => {
    renderForm(context);

    const run = `/history/import?run=${RUN_ID}`;
    expect(screen.getByTestId("new-exercise-back").getAttribute("href")).toBe(run);
    expect(screen.getByTestId("new-exercise-cancel").getAttribute("href")).toBe(run);
  });

  it("returns to the run with the new exercise, and answers nothing itself", async () => {
    respondWith = () =>
      new Response(JSON.stringify({ slug: "cable-woodchopper-pro", id: CREATED_ID }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    const user = userEvent.setup();
    renderForm(context);

    await user.click(screen.getByTestId("pick-muscle-chest"));
    await user.click(screen.getByTestId("create-exercise"));

    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledTimes(1);
    });

    const [href] = router.replace.mock.calls[0] as [string];
    const url = new URL(href, "http://localhost");
    expect(url.origin).toBe("http://localhost");
    expect(url.pathname).toBe("/history/import");
    expect(url.searchParams.get("run")).toBe(RUN_ID);
    expect(url.searchParams.get("sourceName")).toBe("Cable Woodchopper Pro");
    expect(url.searchParams.get("created")).toBe(CREATED_ID);
    expect(router.push).not.toHaveBeenCalled();

    // One request: the exercise. The mapping is the person's choice, made on
    // the import screen with the new exercise offered, never made here.
    expect(posted.map((request) => request.url)).toEqual(["/api/exercises"]);
  });

  it("returns to the run even when its own address names somewhere else", async () => {
    // What the page was opened with, return URLs and all. The form reads none
    // of it: its way out is built from the context the server checked.
    window.history.replaceState(
      null,
      "",
      `/library/new?importRun=${RUN_ID}&sourceName=Cable+Woodchopper+Pro` +
        "&returnTo=https%3A%2F%2Fevil.example%2F&next=%2F%2Fevil.example",
    );
    respondWith = () =>
      new Response(JSON.stringify({ slug: "cable-woodchopper-pro", id: CREATED_ID }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    const user = userEvent.setup();

    try {
      renderForm(context);

      await user.click(screen.getByTestId("pick-muscle-chest"));
      await user.click(screen.getByTestId("create-exercise"));

      await waitFor(() => {
        expect(router.replace).toHaveBeenCalledTimes(1);
      });
      expect(router.replace).toHaveBeenCalledWith(
        importReturnHref(context, CREATED_ID),
      );
      const [href] = router.replace.mock.calls[0] as [string];
      expect(href.startsWith("/history/import?")).toBe(true);
      expect([...new URL(href, "http://localhost").searchParams.keys()]).toEqual([
        "run",
        "sourceName",
        "created",
      ]);
      expect(router.push).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("cuts a long name down to what an exercise name may be", () => {
    renderForm({ runId: RUN_ID, sourceName: "x".repeat(200) });

    expect(
      (screen.getByTestId("exercise-name-input") as HTMLInputElement).value,
    ).toHaveLength(120);
  });
});
