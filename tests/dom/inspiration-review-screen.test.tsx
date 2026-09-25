import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InspirationReviewScreen } from "@/features/inspiration/review-screen";
import type * as InspirationClient from "@/lib/inspiration/client";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import {
  MATCH_RESULTS_SCHEMA_VERSION,
  type InspirationCandidate,
  type InspirationDetail,
  type InspirationFailureReason,
} from "@/lib/inspiration/contract";
import type { ExerciseTaxonomy } from "@/server/repositories/taxonomy";

/**
 * `/inspiration/[id]` — the four outcomes and the evidence behind them.
 *
 * The invariant under test is the feature's whole reason for existing: nothing
 * is written until a button is pressed, and each button writes exactly the
 * decision its label claims. So every assertion here is about which decision
 * left the screen, and about the ranked matches being rendered from the stored
 * envelope rather than recomputed.
 */

const api = vi.hoisted(() => ({
  listInspirations: vi.fn(),
  getInspiration: vi.fn(),
  postInspirationUrl: vi.fn(),
  postInspirationUpload: vi.fn(),
  postDrain: vi.fn(),
  postCandidateName: vi.fn(),
  postCandidateDecision: vi.fn(),
  deleteInspiration: vi.fn(),
}));

/**
 * The functions are stubbed; `InspirationError` is not. The screens branch on
 * that class, so a mock that replaced it would test a branch that cannot run.
 */
vi.mock("@/lib/inspiration/client", async (importOriginal) => ({
  ...(await importOriginal<typeof InspirationClient>()),
  ...api,
}));

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/inspiration/one",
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

const INSPIRATION_ID = "01936b3c-0000-7000-8000-0000000f1001";
const CANDIDATE_ID = "01936b3c-0000-7000-8000-0000000f1002";
const SQUAT_ID = "01936b3c-0000-7000-8000-0000000f1003";
const LUNGE_ID = "01936b3c-0000-7000-8000-0000000f1004";

const TAXONOMY: ExerciseTaxonomy = {
  muscles: [
    {
      id: "m1",
      name: "Quadriceps",
      slug: "quadriceps",
      region: "Legs",
      parentId: null,
    },
    { id: "m2", name: "Chest", slug: "chest", region: "Chest", parentId: null },
  ],
  equipment: [{ id: "e1", name: "Bodyweight", slug: "bodyweight" }],
  movementPatterns: [
    { id: "p1", name: "Knee Dominant", slug: "knee-dominant" },
    { id: "p2", name: "Hip Hinge", slug: "hip-hinge" },
  ],
  categories: [],
  bodyRegions: [],
};

function candidate(
  overrides: Partial<InspirationCandidate> = {},
): InspirationCandidate {
  return {
    id: CANDIDATE_ID,
    position: 0,
    status: "pending_review",
    proposedName: "Air Squat Variation 18",
    movementPatternRaw: "squat",
    primaryMusclesRaw: ["quads"],
    secondaryMusclesRaw: [],
    equipmentRaw: ["bodyweight"],
    benefits: ["Builds knee-dominant strength with no equipment."],
    suggestedRepMin: 8,
    suggestedRepMax: 12,
    confidence: 0.9,
    segment: { startSeconds: 2, endSeconds: 6 },
    normalized: {
      name: "air squat variation 18",
      slug: "air-squat-variation-18",
      movementPatternSlug: "knee-dominant",
      primaryMuscleSlugs: ["quadriceps"],
      secondaryMuscleSlugs: [],
      equipmentSlugs: ["bodyweight"],
      unresolved: [],
    },
    matchResults: {
      schemaVersion: MATCH_RESULTS_SCHEMA_VERSION,
      rungs: [{ rung: "exact", outcome: "hit", matches: [] }],
      ranked: [
        { exerciseId: SQUAT_ID, score: 1, rung: "exact", confident: true },
        { exerciseId: LUNGE_ID, score: 0.62, rung: "fuzzy", confident: false },
      ],
      confident: true,
    },
    fromModel: true,
    resolvedExercise: null,
    decidedAt: null,
    matchedExercises: [
      { id: SQUAT_ID, name: "Air Squat Variation 18", slug: "air-squat-variation-18" },
      { id: LUNGE_ID, name: "Split Squat", slug: "split-squat" },
    ],
    ...overrides,
  };
}

function detail(overrides: Partial<InspirationDetail> = {}): InspirationDetail {
  return {
    id: INSPIRATION_ID,
    status: "needs_review",
    title: "Squat from a reel",
    sourceUrl: "https://www.instagram.com/reel/abc/",
    resolver: "instagram",
    needsUpload: false,
    failureReason: null,
    createdAt: "2026-09-08T12:00:00.000Z",
    notes: null,
    media: {
      kind: "image",
      url: "/media/inspirations/one/abc.png",
      durationSeconds: null,
      width: 1,
      height: 1,
    },
    candidates: [candidate()],
    ...overrides,
  };
}

function renderScreen(payload: InspirationDetail) {
  api.getInspiration.mockResolvedValue(payload);

  return render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        })
      }
    >
      <InspirationReviewScreen inspirationId={INSPIRATION_ID} taxonomy={TAXONOMY} />
      <Sheets />
    </QueryClientProvider>,
  );
}

/** The candidate card, once the detail request has landed. */
async function card(candidateId = CANDIDATE_ID) {
  return within(await screen.findByTestId(`candidate-${candidateId}`));
}

beforeEach(() => {
  // The screen refetches rather than reading these, but they answer the shapes
  // the client really returns so a test cannot come to depend on undefined.
  api.postCandidateDecision.mockResolvedValue({
    inspiration: detail(),
    exerciseId: SQUAT_ID,
  });
  api.postCandidateName.mockResolvedValue(detail());
  api.deleteInspiration.mockResolvedValue(undefined);
});

afterEach(() => {
  resetUi();
  vi.clearAllMocks();
});

describe("inspiration review screen", () => {
  it("shows the media it stored and what the model read from it", async () => {
    renderScreen(detail());

    expect(
      (await screen.findByTestId("inspiration-media"))
        .querySelector("img")
        ?.getAttribute("src"),
    ).toBe("/media/inspirations/one/abc.png");
    const body = await card();
    // The candidate's own heading, not the match row that names the same
    // exercise underneath it.
    expect(
      screen.getByTestId(`candidate-${CANDIDATE_ID}`).querySelector(".t-head")
        ?.textContent,
    ).toBe("Air Squat Variation 18");
    expect(screen.getByTestId(`candidate-${CANDIDATE_ID}`).textContent).toContain(
      "90% sure",
    );
    // The raw strings the model used, not the slugs they resolved to.
    expect(body.getByText("quads")).toBeDefined();
    expect(screen.getByTestId(`candidate-${CANDIDATE_ID}`).textContent).toContain(
      "Seen from 2s to 6s",
    );
  });

  it("ranks the library matches with the rung and the score that found them", async () => {
    renderScreen(detail());

    const exact = await screen.findByTestId(`candidate-match-${SQUAT_ID}`);
    expect(exact.textContent).toContain("Air Squat Variation 18");
    expect(exact.textContent).toContain("Exact name match");
    expect(exact.textContent).toContain("100%");
    expect(exact.textContent).toContain("Confident");

    const fuzzy = screen.getByTestId(`candidate-match-${LUNGE_ID}`);
    expect(fuzzy.textContent).toContain("Split Squat");
    expect(fuzzy.textContent).toContain("Similar name");
    expect(fuzzy.textContent).toContain("62%");
    expect(fuzzy.textContent).not.toContain("Confident");
  });

  it("links the candidate to the exercise the ladder put first", async () => {
    const user = userEvent.setup();
    renderScreen(detail());

    await user.click((await card()).getByTestId("candidate-link"));

    await waitFor(() => {
      expect(api.postCandidateDecision).toHaveBeenCalledWith(CANDIDATE_ID, {
        outcome: "link",
        exerciseId: SQUAT_ID,
      });
    });
  });

  it("creates a new exercise from the muscles and equipment the ladder resolved", async () => {
    const user = userEvent.setup();
    renderScreen(detail());

    await user.click((await card()).getByTestId("candidate-create"));

    await waitFor(() => {
      expect(api.postCandidateDecision).toHaveBeenCalledWith(CANDIDATE_ID, {
        outcome: "create_new",
        // Bodyweight-only equipment and a resolved pattern, so nothing had to
        // be picked by hand.
        modality: "bodyweight",
        movementPatternSlug: "knee-dominant",
        muscleSlugs: ["quadriceps"],
        equipmentSlugs: ["bodyweight"],
      });
    });
  });

  it("creates a variant of the base exercise with the relationship chosen", async () => {
    const user = userEvent.setup();
    renderScreen(detail());

    const body = await card();
    await user.click(body.getByTestId("candidate-variant"));

    await waitFor(() => {
      expect(api.postCandidateDecision).toHaveBeenCalledWith(CANDIDATE_ID, {
        outcome: "create_variant",
        baseExerciseId: SQUAT_ID,
        relationship: "variation",
        modality: "bodyweight",
        movementPatternSlug: "knee-dominant",
        muscleSlugs: ["quadriceps"],
        equipmentSlugs: ["bodyweight"],
      });
    });
  });

  it("rejects a candidate without writing an exercise", async () => {
    const user = userEvent.setup();
    renderScreen(detail());

    await user.click((await card()).getByTestId("candidate-reject"));

    await waitFor(() => {
      expect(api.postCandidateDecision).toHaveBeenCalledWith(CANDIDATE_ID, {
        outcome: "reject",
      });
    });
  });

  it("will not create anything until a muscle is chosen", async () => {
    const user = userEvent.setup();
    renderScreen(
      detail({
        candidates: [
          candidate({
            normalized: {
              name: "wall ball scoop",
              slug: "wall-ball-scoop",
              movementPatternSlug: null,
              primaryMuscleSlugs: [],
              secondaryMuscleSlugs: [],
              equipmentSlugs: [],
              unresolved: [{ field: "primaryMuscle", value: "hip flexors" }],
            },
          }),
        ],
      }),
    );

    const body = await card();
    expect(
      body.getByTestId("candidate-create").getAttribute("disabled"),
    ).not.toBeNull();
    // The taxonomy is never invented for the reader; the unresolved string is
    // named and they choose.
    expect(screen.getByTestId(`candidate-${CANDIDATE_ID}`).textContent).toContain(
      "hip flexors",
    );

    await user.click(body.getByTestId("pick-muscle-quadriceps"));
    await user.click(body.getByTestId("candidate-pattern"));
    await user.click(screen.getByTestId("pick-candidate-pattern-hip-hinge"));
    await user.click(body.getByTestId("candidate-create"));

    await waitFor(() => {
      expect(api.postCandidateDecision).toHaveBeenCalledWith(CANDIDATE_ID, {
        outcome: "create_new",
        modality: "bodyweight",
        movementPatternSlug: "hip-hinge",
        muscleSlugs: ["quadriceps"],
        equipmentSlugs: [],
      });
    });
  });

  it("prefills the movement pattern the ladder resolved", async () => {
    renderScreen(detail());

    const body = await card();
    // The row reads the pattern's name, not its slug, and the create is ready.
    expect(body.getByTestId("candidate-pattern").textContent).toContain(
      "Knee Dominant",
    );
    expect(body.getByTestId("candidate-create").getAttribute("disabled")).toBeNull();
  });

  it("will not create anything until a movement pattern is chosen", async () => {
    const user = userEvent.setup();
    renderScreen(
      detail({
        candidates: [
          candidate({
            normalized: {
              name: "wall ball scoop",
              slug: "wall-ball-scoop",
              movementPatternSlug: null,
              primaryMuscleSlugs: ["quadriceps"],
              secondaryMuscleSlugs: [],
              equipmentSlugs: [],
              unresolved: [],
            },
          }),
        ],
      }),
    );

    const body = await card();
    // A muscle is resolved, so the pattern is the only thing still missing —
    // an exercise with no pattern is invisible to the planner.
    expect(
      body.getByTestId("candidate-create").getAttribute("disabled"),
    ).not.toBeNull();
    expect(
      body.getByTestId("candidate-variant").getAttribute("disabled"),
    ).not.toBeNull();

    await user.click(body.getByTestId("candidate-pattern"));
    await user.click(screen.getByTestId("pick-candidate-pattern-knee-dominant"));

    expect(body.getByTestId("candidate-create").getAttribute("disabled")).toBeNull();
    await user.click(body.getByTestId("candidate-create"));

    await waitFor(() => {
      expect(api.postCandidateDecision).toHaveBeenCalledWith(CANDIDATE_ID, {
        outcome: "create_new",
        modality: "bodyweight",
        movementPatternSlug: "knee-dominant",
        muscleSlugs: ["quadriceps"],
        equipmentSlugs: [],
      });
    });
  });

  it("offers the name form when nothing was analysed", async () => {
    const user = userEvent.setup();
    renderScreen(
      detail({
        candidates: [],
        failureReason: "analysis_empty",
        status: "needs_review",
      }),
    );

    expect((await screen.findByTestId("inspiration-failure")).textContent).toContain(
      "The model found no exercise in this",
    );

    const submit = screen.getByTestId("candidate-name-submit");
    expect(submit.getAttribute("disabled")).not.toBeNull();

    await user.type(screen.getByTestId("candidate-name"), "Wall ball scoop");
    await user.click(screen.getByTestId("candidate-name-submit"));

    await waitFor(() => {
      expect(api.postCandidateName).toHaveBeenCalledWith(INSPIRATION_ID, {
        name: "Wall ball scoop",
      });
    });
  });

  it("says why processing stopped, in its own words for each reason", async () => {
    const cases: [InspirationFailureReason, string][] = [
      ["media_unreadable", "could not be read"],
      ["ffmpeg_unavailable", "cannot read video"],
      ["analysis_failed", "could not be reached"],
      ["analysis_invalid", "was not an analysis"],
      ["analysis_empty", "found no exercise"],
    ];

    for (const [reason, sentence] of cases) {
      const { unmount } = renderScreen(
        detail({
          candidates: [],
          failureReason: reason,
          status: reason === "analysis_empty" ? "needs_review" : "failed",
        }),
      );

      expect((await screen.findByTestId("inspiration-failure")).textContent).toContain(
        sentence,
      );

      // A `failed` entry has nothing to review; an analysis fallback still does.
      if (reason === "analysis_empty") {
        expect(screen.getByTestId("candidate-name")).toBeDefined();
      } else {
        expect(screen.queryByTestId("candidate-name")).toBeNull();
        expect(screen.getByTestId("inspiration-nothing-to-review")).toBeDefined();
      }

      unmount();
    }
  });

  it("keeps a decided candidate on screen and links it into the library", async () => {
    renderScreen(
      detail({
        status: "approved",
        candidates: [
          candidate({
            status: "created_new",
            decidedAt: "2026-09-08T13:00:00.000Z",
            resolvedExercise: {
              id: SQUAT_ID,
              name: "Wall Ball Scoop",
              slug: "wall-ball-scoop",
            },
          }),
        ],
      }),
    );

    const body = await card();
    expect(screen.getByTestId(`candidate-${CANDIDATE_ID}`).textContent).toContain(
      "Added as a new exercise",
    );
    expect(
      body.getByTestId(`candidate-exercise-${CANDIDATE_ID}`).getAttribute("href"),
    ).toBe("/library/wall-ball-scoop");
    // Nothing left to decide, so no outcome buttons are offered.
    expect(screen.queryByTestId("candidate-link")).toBeNull();
    expect(screen.getByTestId("inspiration-all-decided")).toBeDefined();
  });

  it("deletes the entry only after the confirmation", async () => {
    const user = userEvent.setup();
    renderScreen(detail());

    await user.click(await screen.findByTestId("inspiration-delete"));
    expect(screen.getByTestId("inspiration-delete-confirm")).toBeDefined();
    expect(api.deleteInspiration).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("inspiration-delete-confirmed"));

    await waitFor(() => {
      expect(api.deleteInspiration).toHaveBeenCalledWith(INSPIRATION_ID);
    });
    expect(router.push).toHaveBeenCalledWith("/inspiration");
  });

  it("opens the delete confirmation named, Delete on top and focus on Keep it", async () => {
    const user = userEvent.setup();
    renderScreen(detail());

    await user.click(await screen.findByTestId("inspiration-delete"));

    const dialog = screen.getByRole("dialog", { name: "Delete this inspiration?" });
    const remove = within(dialog).getByTestId("inspiration-delete-confirmed");
    const keep = within(dialog).getByTestId("inspiration-delete-cancel");
    expect(
      remove.compareDocumentPosition(keep) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(document.activeElement).toBe(keep);
  });

  it("deletes nothing when Enter is held on the button that opened the confirmation", async () => {
    const user = userEvent.setup();
    renderScreen(detail());
    (await screen.findByTestId("inspiration-delete")).focus();

    // The press that opens the confirmation keeps repeating inside it.
    await user.keyboard("{Enter>15/}");

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.deleteInspiration).not.toHaveBeenCalled();
  });
});
