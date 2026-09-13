import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CycleEditor } from "@/features/cycles/cycle-editor";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { CYCLE_DAY_COUNT, cyclePlanSchema } from "@/lib/cycles/plan-input";
import type { EditableCycle } from "@/server/repositories/cycle-editor";

/**
 * The builder's client half. The server half is
 * tests/integration/cycle-builder-route.test.ts, and both go through
 * `cyclePlanSchema` — the last test asserts that directly, because every test
 * above it would still pass against a second, drifting client copy.
 */

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/plan/new",
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const SQUAT = { id: "01936b3c-0000-7000-8000-0000000000a1", name: "Back Squat" };
const ROW = { id: "01936b3c-0000-7000-8000-0000000000a2", name: "Barbell Row" };
/** The cycle a review-driven draft follows, and the one it lands in. */
const PREVIOUS_CYCLE = "01936b3c-0000-7000-8000-0000000000c1";
const REPLACEMENT_CYCLE = "01936b3c-0000-7000-8000-0000000000c2";

let sent: { url: string; method: string | undefined; body: unknown }[] = [];

function activeCycle(): EditableCycle {
  return {
    id: "01936b3c-0000-7000-8000-0000000000ff",
    status: "active",
    revision: 0,
    startsOn: "2026-09-07",
    endsOn: "2026-09-20",
    goal: "Peak",
    source: "manual",
    draft: null,
    previousCycleId: null,
    diff: null,
    days: Array.from({ length: CYCLE_DAY_COUNT }, (_, dayOffset) => ({
      dayOffset,
      name: null,
      isRest: false,
      estimatedMinutes: null,
      notes: null,
      groups: [],
      exercises: [],
    })),
  };
}

/**
 * A drafted next cycle: written by the model, following a measured cycle, with
 * the comparison the plan screen is meant to show above the editor.
 */
function reviewDraft(overrides: Partial<EditableCycle> = {}): EditableCycle {
  return {
    ...activeCycle(),
    status: "draft",
    source: "ai",
    draft: { summary: "Bench goes up, the rest holds.", warnings: ["No hinge fits."] },
    previousCycleId: PREVIOUS_CYCLE,
    diff: {
      schemaVersion: 1,
      summary: { added: 0, removed: 0, changed: 1, kept: 0, moved: 0 },
      days: [
        {
          dayOffset: 0,
          kind: "changed",
          changes: [
            {
              kind: "targets",
              exerciseId: SQUAT.id,
              name: SQUAT.name,
              before: {
                sets: 3,
                repMin: 8,
                repMax: 8,
                targetDurationSeconds: null,
                targetLoadKg: 60,
                targetRir: 2,
                targetRpe: null,
                progressionStrategy: "linear",
              },
              after: {
                sets: 3,
                repMin: 8,
                repMax: 8,
                targetDurationSeconds: null,
                targetLoadKg: 62.5,
                targetRir: 2,
                targetRpe: null,
                progressionStrategy: "linear",
              },
              fields: ["targetLoadKg"],
              allowedActionKind: "increase_weight",
              explanation: "Every set hit its target, so the load goes up.",
            },
          ],
        },
      ],
    },
    ...overrides,
  };
}

function renderEditor(cycle?: EditableCycle, aiEnabled = false): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      {cycle === undefined ? (
        <CycleEditor />
      ) : (
        <CycleEditor cycle={cycle} aiEnabled={aiEnabled} unitSystem="metric" />
      )}
      <Sheets />
    </QueryClientProvider>,
  );
}

/** Adds an exercise to a day through the picker, as a user would. */
async function addExercise(
  user: ReturnType<typeof userEvent.setup>,
  dayIndex: number,
  exercise: { id: string; name: string },
): Promise<void> {
  await user.click(screen.getByTestId(`add-exercise-${dayIndex}`));
  await user.type(screen.getByTestId("exercise-search-input"), exercise.name);
  await user.click(await screen.findByTestId(`pick-exercise-${exercise.id}`));
}

beforeEach(() => {
  sent = [];
  router.push.mockClear();
  router.refresh.mockClear();

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      sent.push({
        url,
        method: init?.method,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });

      if (url.startsWith("/api/exercises")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              rows: [
                { ...SQUAT, modality: "strength" },
                { ...ROW, modality: "strength" },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }

      // The review's own routes answer the shapes their clients parse; a
      // literal id would fail the uuid the contract insists on.
      if (url.endsWith("/review/deterministic-plan")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ cycleId: REPLACEMENT_CYCLE, existing: false }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }

      if (url.endsWith("/review/ai-plan")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              cycleId: REPLACEMENT_CYCLE,
              existing: false,
              source: "ai",
              summary: "A second answer.",
              warnings: [],
              fallbackReason: null,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }

      return Promise.resolve(
        new Response(JSON.stringify({ cycleId: "new-cycle-id" }), {
          status: 201,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetUi();
});

/** The id of the one real group on offer in an exercise's group picker. */
function offeredGroupId(dayIndex: number, exerciseIndex: number): string {
  const prefix = `pick-group-${dayIndex}-${exerciseIndex}-`;
  const option = screen
    .getAllByTestId(new RegExp(`^${prefix}`))
    .find((element) => element.getAttribute("data-testid") !== `${prefix}none`);
  const testId = option?.getAttribute("data-testid") ?? "";
  return testId.slice(prefix.length);
}

describe("cycle editor", () => {
  it("offers the coach on a saved cycle, and not while writing a new one", () => {
    const entry = <span data-testid="stub-coach">Ask Kai</span>;

    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <CycleEditor cycle={activeCycle()} coachEntry={entry} />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("stub-coach")).toBeDefined();
    unmount();

    // A cycle that does not exist yet is nothing to ask questions about.
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CycleEditor coachEntry={entry} />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("stub-coach")).toBeNull();
  });

  it("starts from fourteen empty days", () => {
    renderEditor();

    for (let dayIndex = 0; dayIndex < CYCLE_DAY_COUNT; dayIndex += 1) {
      expect(screen.getByTestId(`day-card-${dayIndex}`)).toBeDefined();
    }
    expect(screen.queryByTestId(`day-card-${CYCLE_DAY_COUNT}`)).toBeNull();
  });

  it("POSTs a new cycle with the exercises the user added", async () => {
    const user = userEvent.setup();
    renderEditor();

    await addExercise(user, 0, SQUAT);
    await user.click(screen.getByTestId("save-cycle"));

    await waitFor(() =>
      expect(sent.some((request) => request.url === "/api/cycles")).toBe(true),
    );

    const save = sent.find((request) => request.url === "/api/cycles");
    expect(save?.method).toBe("POST");

    const body = save?.body as { days: { exercises: { exerciseId: string }[] }[] };
    expect(body.days).toHaveLength(CYCLE_DAY_COUNT);
    expect(body.days[0]?.exercises).toHaveLength(1);
    expect(body.days[0]?.exercises[0]?.exerciseId).toBe(SQUAT.id);

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/plan/new-cycle-id"));
  });

  it("shows a picked exercise by name rather than by id", async () => {
    const user = userEvent.setup();
    renderEditor();

    await addExercise(user, 2, ROW);

    expect(screen.getByTestId("exercise-name-2-0").textContent).toBe(ROW.name);
  });

  it("hides a day's exercises once it is marked rest", async () => {
    const user = userEvent.setup();
    renderEditor();

    await addExercise(user, 0, SQUAT);
    await user.click(screen.getByTestId("rest-toggle-0"));

    expect(screen.queryByTestId("exercise-row-0-0")).toBeNull();
    expect(screen.queryByTestId("add-exercise-0")).toBeNull();
  });

  it("refuses to save a rest day that still carries exercises", async () => {
    const user = userEvent.setup();
    renderEditor();

    await addExercise(user, 0, SQUAT);
    await user.click(screen.getByTestId("rest-toggle-0"));
    await user.click(screen.getByTestId("save-cycle"));

    // The row is hidden but still in the form values, and the schema is what
    // catches it — it would render as rest on /today and as work in the logger.
    await waitFor(() => expect(screen.getByTestId("day-error-0")).toBeDefined());
    expect(sent.some((request) => request.url === "/api/cycles")).toBe(false);
  });

  it("refuses to save a rep range that runs backwards", async () => {
    const user = userEvent.setup();
    renderEditor();

    await addExercise(user, 0, SQUAT);
    await user.click(screen.getByTestId("exercise-row-0-0"));
    await user.clear(screen.getByTestId("rep-min-0-0-value"));
    await user.type(screen.getByTestId("rep-min-0-0-value"), "12");
    await user.clear(screen.getByTestId("rep-max-0-0-value"));
    await user.type(screen.getByTestId("rep-max-0-0-value"), "6");
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));
    await user.click(screen.getByTestId("save-cycle"));

    await waitFor(() => expect(screen.getByTestId("exercise-error-0-0")).toBeDefined());
    expect(sent.some((request) => request.url === "/api/cycles")).toBe(false);
  });

  it("sends an emptied optional target as null rather than NaN", async () => {
    const user = userEvent.setup();
    renderEditor();

    await addExercise(user, 0, SQUAT);
    // A timed exercise has no load; `valueAsNumber` on an empty box would send
    // NaN and the schema would answer "invalid number" for a field that is
    // genuinely optional.
    await user.click(screen.getByTestId("exercise-row-0-0"));
    await user.clear(screen.getByTestId("rep-min-0-0-value"));
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));
    await user.click(screen.getByTestId("save-cycle"));

    await waitFor(() =>
      expect(sent.some((request) => request.url === "/api/cycles")).toBe(true),
    );

    const body = sent.find((request) => request.url === "/api/cycles")?.body as {
      days: { exercises: { repMin: number | null }[] }[];
    };
    expect(body.days[0]?.exercises[0]?.repMin).toBeNull();
  });

  it("groups an exercise into a circuit and sends the link", async () => {
    const user = userEvent.setup();
    renderEditor();

    await addExercise(user, 0, SQUAT);

    // Adding a group opens its sheet; the kind is picked there.
    await user.click(screen.getByTestId("add-group-0"));
    expect(screen.getByTestId("group-settings-0-0")).toBeDefined();
    await user.click(screen.getByTestId("group-kind-0-0"));
    await user.click(screen.getByTestId("pick-group-kind-0-0-circuit"));
    await user.click(screen.getByTestId("group-done-0-0"));

    // The exercise joins it from its own settings.
    await user.click(screen.getByTestId("exercise-row-0-0"));
    await user.click(screen.getByTestId("group-0-0"));
    const groupId = offeredGroupId(0, 0);
    await user.click(screen.getByTestId(`pick-group-0-0-${groupId}`));
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));

    // The row now carries the bracket label of its group.
    expect(screen.getByTestId("edit-group-0-0").textContent).toContain("Circuit");

    await user.click(screen.getByTestId("save-cycle"));

    await waitFor(() =>
      expect(sent.some((request) => request.url === "/api/cycles")).toBe(true),
    );

    const body = sent.find((request) => request.url === "/api/cycles")?.body as {
      days: { groups: { kind: string }[]; exercises: { groupId: string | null }[] }[];
    };
    expect(body.days[0]?.groups[0]?.kind).toBe("circuit");
    expect(body.days[0]?.exercises[0]?.groupId).toBe(groupId);
  });

  it("un-groups an exercise when its group is removed", async () => {
    const user = userEvent.setup();
    renderEditor();

    await addExercise(user, 0, SQUAT);
    await user.click(screen.getByTestId("add-group-0"));
    await user.click(screen.getByTestId("group-done-0-0"));

    await user.click(screen.getByTestId("exercise-row-0-0"));
    await user.click(screen.getByTestId("group-0-0"));
    await user.click(screen.getByTestId(`pick-group-0-0-${offeredGroupId(0, 0)}`));
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));

    await user.click(screen.getByTestId("edit-group-0-0"));
    await user.click(screen.getByTestId("remove-group-0-0"));
    await user.click(screen.getByTestId("save-cycle"));

    await waitFor(() =>
      expect(sent.some((request) => request.url === "/api/cycles")).toBe(true),
    );

    // Left behind, the dangling reference would make the whole plan unsaveable
    // with the error attached to a day the user is not looking at.
    const body = sent.find((request) => request.url === "/api/cycles")?.body as {
      days: { exercises: { groupId: string | null }[] }[];
    };
    expect(body.days[0]?.exercises[0]?.groupId).toBeNull();
  });

  it("PUTs when editing an existing draft", async () => {
    const user = userEvent.setup();
    renderEditor({ ...activeCycle(), status: "draft" });

    await addExercise(user, 1, ROW);
    await user.click(screen.getByTestId("save-cycle"));

    await waitFor(() =>
      expect(sent.some((request) => request.method === "PUT")).toBe(true),
    );

    const save = sent.find((request) => request.method === "PUT");
    expect(save?.url).toBe("/api/cycles/01936b3c-0000-7000-8000-0000000000ff");
  });

  it("locks an active cycle instead of offering to save it", () => {
    renderEditor(activeCycle());

    expect(screen.getByTestId("cycle-locked-notice")).toBeDefined();
    expect(screen.queryByTestId("save-cycle")).toBeNull();
    // Activation and discard belong to drafts only.
    expect(screen.queryByTestId("activate-cycle")).toBeNull();
    expect(screen.queryByTestId("delete-cycle")).toBeNull();
  });

  it("asks before discarding a draft and reports a refusal", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response(
          JSON.stringify({ error: { code: "conflict", message: "Already active." } }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    renderEditor({ ...activeCycle(), status: "draft" });
    await user.click(screen.getByTestId("delete-cycle"));
    expect(screen.getByTestId("delete-cycle-confirm")).toBeDefined();

    await user.click(screen.getByTestId("delete-cycle-confirmed"));

    // The confirm stays up with the reason; nothing pretends the draft is gone.
    expect(await screen.findByTestId("delete-error")).toBeDefined();
    expect(screen.getByTestId("delete-cycle-confirm")).toBeDefined();
    expect(router.push).not.toHaveBeenCalledWith("/plan");
  });

  it("offers activation on a draft and does not pretend it succeeded", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: { code: "conflict", message: "You already have an active cycle." },
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    renderEditor({ ...activeCycle(), status: "draft" });
    await user.click(screen.getByTestId("activate-cycle"));

    // Approval is transactional and one-shot, so it is deliberately NOT
    // optimistic (FRONTEND_DATA_ARCHITECTURE.md §4).
    expect(await screen.findByTestId("activate-error")).toBeDefined();
    expect(router.push).not.toHaveBeenCalledWith("/today");
  });

  it("keeps an active cycle's rows shut rather than only hiding the save", async () => {
    const user = userEvent.setup();
    renderEditor(activeCycle());

    // The disabled fieldset is what stops a tap reaching a sheet; without it the
    // rows would still open and write into a cycle sessions are logged against.
    await user.click(screen.getByTestId("rest-toggle-0"));
    expect(screen.queryByTestId("exercise-settings")).toBeNull();
    expect(screen.queryByTestId("add-exercise-0")).not.toBeNull();
    await user.click(screen.getByTestId("add-exercise-0"));
    expect(screen.queryByTestId("exercise-picker")).toBeNull();
  });

  it("carries a group's kind, label, rounds and rest into the saved plan", async () => {
    const user = userEvent.setup();
    renderEditor();

    await addExercise(user, 0, SQUAT);
    await user.click(screen.getByTestId("add-group-0"));

    await user.click(screen.getByTestId("group-kind-0-0"));
    await user.click(screen.getByTestId("pick-group-kind-0-0-circuit"));
    await user.type(screen.getByTestId("group-label-0-0"), "A");
    await user.click(
      within(screen.getByTestId("group-rounds-0-0")).getByRole("button", {
        name: "Increase",
      }),
    );
    await user.click(
      within(screen.getByTestId("group-rest-0-0")).getByRole("button", {
        name: "Increase",
      }),
    );
    await user.click(screen.getByTestId("group-done-0-0"));

    // An empty group still reads on the day, so it can be found and finished.
    expect(screen.getByTestId("edit-group-0-0").textContent).toContain("Circuit A");

    await user.click(screen.getByTestId("save-cycle"));
    await waitFor(() =>
      expect(sent.some((request) => request.url === "/api/cycles")).toBe(true),
    );

    const body = sent.find((request) => request.url === "/api/cycles")?.body as {
      days: {
        groups: {
          kind: string;
          label: string | null;
          rounds: number | null;
          restSecondsAfter: number | null;
        }[];
      }[];
    };
    expect(body.days[0]?.groups[0]).toMatchObject({
      kind: "circuit",
      label: "A",
      rounds: 1,
      restSecondsAfter: 15,
    });
  });

  it("says nothing about the origin of a cycle the user wrote", () => {
    renderEditor({ ...activeCycle(), status: "draft" });

    expect(screen.queryByTestId("draft-banner")).toBeNull();
  });

  it("presents a generated draft as something to review", () => {
    renderEditor({
      ...activeCycle(),
      status: "draft",
      source: "deterministic",
      draft: {
        summary: "Three full-body days a week for two weeks.",
        warnings: ["No hinge exercise fits your equipment."],
      },
    });

    expect(screen.getByTestId("draft-source").textContent).toContain(
      "Starter template",
    );
    expect(screen.getByTestId("draft-summary").textContent).toBe(
      "Three full-body days a week for two weeks.",
    );
    expect(screen.getByTestId("draft-warnings").textContent).toContain(
      "No hinge exercise fits your equipment.",
    );
    // Nothing to ask again without a model behind it.
    expect(screen.queryByTestId("regenerate-cycle")).toBeNull();
  });

  it("asks for a different plan and opens the one it gets back", async () => {
    const user = userEvent.setup();
    renderEditor(
      {
        ...activeCycle(),
        status: "draft",
        source: "ai",
        draft: { summary: "Upper/lower split.", warnings: [] },
      },
      true,
    );

    await user.click(screen.getByTestId("regenerate-cycle"));

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith("/plan/new-cycle-id");
    });
    const call = sent.find((request) => request.url === "/api/cycles/generate");
    expect(call?.body).toEqual({ regenerate: true });
  });

  it("shows what a review-driven draft changes, above the editor", () => {
    renderEditor(reviewDraft(), true);

    const panel = screen.getByTestId("plan-diff");
    expect(panel.textContent).toContain("Changes from your last cycle");
    expect(
      within(panel).getByTestId(`plan-diff-change-${SQUAT.id}`).textContent,
    ).toContain("60 kg → 62.5 kg");
    // The panel carries the draft's warnings, so the banner above does not
    // print the same sentence a second time.
    expect(screen.getByTestId("plan-diff-warnings").textContent).toContain(
      "No hinge fits.",
    );
    expect(screen.queryByTestId("draft-warnings")).toBeNull();
    // The editor is still an editor: the plan can be changed before it starts.
    expect(screen.getByTestId("cycle-form")).toBeDefined();
  });

  it("keeps the panel off a draft that follows nothing", () => {
    renderEditor(
      {
        ...activeCycle(),
        status: "draft",
        source: "ai",
        draft: { summary: "Upper/lower split.", warnings: [] },
      },
      true,
    );

    expect(screen.queryByTestId("plan-diff")).toBeNull();
    expect(screen.getByTestId("delete-cycle").textContent).toContain(
      "Discard this draft",
    );
  });

  it("calls throwing away a proposed plan a rejection", async () => {
    const user = userEvent.setup();
    renderEditor(reviewDraft(), true);

    expect(screen.getByTestId("delete-cycle").textContent).toContain(
      "Reject this plan",
    );

    await user.click(screen.getByTestId("delete-cycle"));
    expect(screen.getByTestId("delete-cycle-confirm").textContent).toContain(
      "Reject this plan?",
    );

    // Same handler as a discard: the draft cycle is deleted.
    await user.click(screen.getByTestId("delete-cycle-confirmed"));
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith("/plan");
    });
    expect(
      sent.some(
        (request) =>
          request.method === "DELETE" &&
          request.url === `/api/cycles/${reviewDraft().id}`,
      ),
    ).toBe(true);
  });

  it("swaps a model's plan for the engine's, planned from the same review", async () => {
    const user = userEvent.setup();
    renderEditor(reviewDraft(), true);

    await user.click(screen.getByTestId("use-deterministic-instead"));

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/plan/${REPLACEMENT_CYCLE}`);
    });
    // Planned from the cycle that was measured, not from the draft being replaced.
    const call = sent.find((request) =>
      request.url.endsWith("/review/deterministic-plan"),
    );
    expect(call?.url).toBe(`/api/cycles/${PREVIOUS_CYCLE}/review/deterministic-plan`);
    expect(call?.body).toEqual({ replaceDraft: true });
    expect(router.refresh).toHaveBeenCalled();
  });

  it("offers no deterministic swap on a draft the engine already wrote", () => {
    renderEditor(reviewDraft({ source: "deterministic" }), true);

    expect(screen.queryByTestId("use-deterministic-instead")).toBeNull();
    // It is still a proposal following a measured cycle, so the panel stays.
    expect(screen.getByTestId("plan-diff")).toBeDefined();
  });

  it("regenerates a review-driven draft from that review rather than from scratch", async () => {
    const user = userEvent.setup();
    renderEditor(reviewDraft(), true);

    await user.click(screen.getByTestId("regenerate-cycle"));

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/plan/${REPLACEMENT_CYCLE}`);
    });
    expect(sent.some((request) => request.url === "/api/cycles/generate")).toBe(false);
    const call = sent.find((request) => request.url.endsWith("/review/ai-plan"));
    expect(call?.url).toBe(`/api/cycles/${PREVIOUS_CYCLE}/review/ai-plan`);
    expect(call?.body).toEqual({ regenerate: true });
  });

  it("is validated by the same schema the Route Handler re-validates with", () => {
    // A second, drifting client copy would pass every test above this one.
    expect(
      cyclePlanSchema.safeParse({ startsOn: "2026-09-07", days: [] }).success,
    ).toBe(false);
  });
});

/**
 * Starting a cycle activates what the SERVER holds, not what is on screen.
 *
 * The two are the same only right after a save, and the plan screen has no
 * autosave: every other moment the user can see one fortnight and begin a
 * different one. Nothing here weakens the server's own refusal — the 409 test
 * above still stands — it closes the door before the request is made.
 */
describe("starting a draft cycle", () => {
  /** A saved draft, exactly as the server handed it over. */
  function savedDraft(): EditableCycle {
    return { ...activeCycle(), status: "draft" };
  }

  it("offers to start a draft nobody has touched", () => {
    renderEditor(savedDraft());

    expect(screen.getByTestId("activate-cycle").hasAttribute("disabled")).toBe(false);
    expect(screen.queryByTestId("activate-needs-save")).toBeNull();
  });

  it("closes starting while an edit is unsaved, and says why", async () => {
    const user = userEvent.setup();
    renderEditor(savedDraft());

    await user.type(screen.getByTestId("cycle-goal-input"), " harder");

    expect(screen.getByTestId("activate-cycle").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("activate-needs-save")).toBeDefined();

    // Disabled rather than merely discouraged: the tap must not reach the route.
    await user.click(screen.getByTestId("activate-cycle"));
    expect(sent.some((request) => request.url.endsWith("/activate"))).toBe(false);
  });

  it("opens starting again once the edit has been saved", async () => {
    const user = userEvent.setup();
    renderEditor(savedDraft());

    await user.type(screen.getByTestId("cycle-goal-input"), " harder");
    await user.click(screen.getByTestId("save-cycle"));

    await waitFor(() =>
      expect(screen.getByTestId("activate-cycle").hasAttribute("disabled")).toBe(false),
    );
    expect(screen.queryByTestId("activate-needs-save")).toBeNull();
  });

  /**
   * The race the gate is really for: a slow save, and a user who keeps typing.
   *
   * The reply is about the plan that was SENT. Treating it as a baseline for
   * whatever is on screen now would mark newer edits saved and let them be
   * activated away; navigating on it would throw them out entirely.
   */
  it("keeps newer edits when a save resolves after them", async () => {
    const user = userEvent.setup();

    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = () => resolve();
    });

    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        sent.push({
          url,
          method: init?.method,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        });

        return held.then(
          () =>
            new Response(JSON.stringify({ cycleId: savedDraft().id }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
        );
      }),
    );

    renderEditor(savedDraft());

    await user.clear(screen.getByTestId("cycle-goal-input"));
    await user.type(screen.getByTestId("cycle-goal-input"), "A");
    await user.click(screen.getByTestId("save-cycle"));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect((sent[0]?.body as { goal: string }).goal).toBe("A");

    await user.clear(screen.getByTestId("cycle-goal-input"));
    await user.type(screen.getByTestId("cycle-goal-input"), "B");

    release();
    await waitFor(() =>
      expect(screen.getByTestId("save-cycle").textContent).toBe("Save cycle"),
    );

    // B is what the user last typed, so B is what stays on screen, stays
    // unsaved, and keeps the cycle from starting on A.
    expect((screen.getByTestId("cycle-goal-input") as HTMLInputElement).value).toBe(
      "B",
    );
    expect(screen.getByTestId("activate-cycle").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("activate-needs-save")).toBeDefined();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("keeps the edits and stays closed when the save is refused", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response(
          JSON.stringify({ error: { code: "conflict", message: "Already active." } }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    renderEditor(savedDraft());

    await user.clear(screen.getByTestId("cycle-goal-input"));
    await user.type(screen.getByTestId("cycle-goal-input"), "Unsaved");
    await user.click(screen.getByTestId("save-cycle"));

    expect(await screen.findByTestId("save-error")).toBeDefined();
    expect((screen.getByTestId("cycle-goal-input") as HTMLInputElement).value).toBe(
      "Unsaved",
    );
    expect(screen.getByTestId("activate-cycle").hasAttribute("disabled")).toBe(true);
  });

  it("edits the cycle a first save created rather than creating a second", async () => {
    const user = userEvent.setup();
    renderEditor();

    await addExercise(user, 0, SQUAT);
    await user.click(screen.getByTestId("save-cycle"));

    await waitFor(() =>
      expect(sent.some((request) => request.url === "/api/cycles")).toBe(true),
    );

    await user.type(screen.getByTestId("cycle-goal-input"), "Base");
    await user.click(screen.getByTestId("save-cycle"));

    await waitFor(() =>
      expect(sent.some((request) => request.url === "/api/cycles/new-cycle-id")).toBe(
        true,
      ),
    );

    const second = sent.find((request) => request.url === "/api/cycles/new-cycle-id");
    expect(second?.method).toBe("PUT");
    // One POST, and only one: a second would leave two cycles behind.
    expect(sent.filter((request) => request.url === "/api/cycles")).toHaveLength(1);
  });
});
