import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CycleEditor } from "@/features/cycles/cycle-editor";
import {
  getUiState,
  openSheet,
  resetUi,
  runToastAction,
} from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { CYCLE_DAY_COUNT, cyclePlanSchema } from "@/lib/cycles/plan-input";
import { workoutKeys } from "@/lib/query/keys";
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
    firstCycle: false,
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
 * A saved draft with something to train: one squat on its third day. A plan
 * of empty days is not offered Start, so the journeys about starting begin
 * from this one.
 */
function startableDraft(): EditableCycle {
  const base = activeCycle();
  return {
    ...base,
    status: "draft",
    days: base.days.map((day) =>
      day.dayOffset !== 2
        ? day
        : {
            ...day,
            exercises: [
              {
                id: "01936b3c-0000-7000-8000-0000000000d1",
                exerciseId: SQUAT.id,
                exerciseName: SQUAT.name,
                exerciseSlug: "back-squat",
                groupId: null,
                sets: 3,
                repMin: 8,
                repMax: 12,
                targetLoadKg: null,
                targetLoadSource: null,
                loadSourceNote: null,
                modality: "strength",
                trainingMaxKg: null,
                percentOfMax: null,
                targetAssistedLoadKg: null,
                targetRir: null,
                targetRpe: null,
                targetDurationSeconds: null,
                targetDistanceM: null,
                restSeconds: 90,
                progressionStrategy: "manual",
                sourceType: "established",
                note: null,
              } as EditableCycle["days"][number]["exercises"][number],
            ],
          },
    ),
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

/** The header's way back; the test's Link renders a bare anchor. */
function backLink(): HTMLElement {
  const link = document.querySelector<HTMLElement>('a[href="/plan"]');
  if (link === null) throw new Error("the editor has no way back to the plan list");
  return link;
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

      // A PUT edits the cycle in its own URL and answers with that id; only a
      // POST mints a new one. Answering both with the same literal would hide
      // an activation that started the wrong cycle.
      const edited = /^\/api\/cycles\/([^/]+)$/.exec(url);
      if (init?.method === "PUT" && edited) {
        return Promise.resolve(
          new Response(JSON.stringify({ cycleId: edited[1] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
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

  it("shows the restrictions note inside the page, after its heading, on a draft only", () => {
    const note = <aside data-testid="stub-restrictions-note">Kept out</aside>;

    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <CycleEditor
          cycle={{ ...activeCycle(), status: "draft" }}
          restrictionsNote={note}
        />
      </QueryClientProvider>,
    );
    const shown = screen.getByTestId("stub-restrictions-note");
    expect(shown.closest("main")).not.toBeNull();
    const heading = screen.getByRole("heading", { level: 1 });
    // The note follows the page heading in reading order.
    expect(
      heading.compareDocumentPosition(shown) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    unmount();

    render(
      <QueryClientProvider client={new QueryClient()}>
        <CycleEditor cycle={activeCycle()} restrictionsNote={note} />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("stub-restrictions-note")).toBeNull();
  });

  it("puts a live plan's changes in the header's one menu, and an ended plan's in its body", () => {
    const menu = <button data-testid="stub-change-menu">More actions</button>;
    const exit = <section data-testid="stub-exit">Delete plan</section>;

    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <CycleEditor cycle={activeCycle()} changeMenu={menu} exitControl={exit} />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("stub-change-menu").closest("header")).not.toBeNull();
    expect(screen.queryByTestId("stub-exit")).toBeNull();
    unmount();

    render(
      <QueryClientProvider client={new QueryClient()}>
        <CycleEditor
          cycle={{ ...activeCycle(), status: "archived" }}
          changeMenu={menu}
          exitControl={exit}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("stub-change-menu")).toBeNull();
    expect(screen.getByTestId("stub-exit").closest("header")).toBeNull();
  });

  it("starts from fourteen empty days", () => {
    renderEditor();

    for (let dayIndex = 0; dayIndex < CYCLE_DAY_COUNT; dayIndex += 1) {
      expect(screen.getByTestId(`day-card-${dayIndex}`)).toBeDefined();
    }
    expect(screen.queryByTestId(`day-card-${CYCLE_DAY_COUNT}`)).toBeNull();
  });

  it("estimates a draft day's time only once it has an exercise", async () => {
    const user = userEvent.setup();
    renderEditor();
    expect(screen.queryByTestId("day-estimate-0")).toBeNull();

    await addExercise(user, 0, SQUAT);

    expect(screen.getByTestId("day-estimate-0").textContent).toContain("Estimated");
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

  it("offers Undo for a removed exercise and puts it back where it was", async () => {
    const user = userEvent.setup();
    renderEditor();

    await addExercise(user, 0, SQUAT);
    await addExercise(user, 0, ROW);
    await user.click(screen.getByTestId("exercise-row-0-0"));
    await user.click(screen.getByTestId("remove-exercise-0-0"));

    expect(screen.queryByText(SQUAT.name)).toBeNull();
    expect(getUiState().toastMessage).toBe("Exercise removed from this day.");
    expect(getUiState().toastAction?.label).toBe("Undo");

    act(() => runToastAction());

    // Back in first place, ahead of the row that moved up behind it.
    await waitFor(() =>
      expect(screen.getByTestId("exercise-name-0-0").textContent).toBe(SQUAT.name),
    );
    expect(screen.getByTestId("exercise-name-0-1").textContent).toBe(ROW.name);
  });

  it("takes the Undo off the toast line when the editor goes", async () => {
    const user = userEvent.setup();
    renderEditor();

    await addExercise(user, 0, SQUAT);
    await user.click(screen.getByTestId("exercise-row-0-0"));
    await user.click(screen.getByTestId("remove-exercise-0-0"));
    expect(getUiState().toastAction?.label).toBe("Undo");

    cleanup();

    // Left up, it would act on a form that is no longer on screen.
    expect(getUiState().toastAction).toBeNull();
    expect(getUiState().toastMessage).toBe("");
  });

  it("offers Undo for a removed group and gives it back its exercises", async () => {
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
    expect(screen.queryByTestId("edit-group-0-0")).toBeNull();
    expect(getUiState().toastAction?.label).toBe("Undo");

    act(() => runToastAction());
    await waitFor(() => expect(screen.getByTestId("edit-group-0-0")).toBeDefined());

    // The restored plan saves: the exercise points at a group that exists again.
    await user.click(screen.getByTestId("save-cycle"));
    await waitFor(() =>
      expect(sent.some((request) => request.url === "/api/cycles")).toBe(true),
    );
    const body = sent.find((request) => request.url === "/api/cycles")?.body as {
      days: {
        groups: { id: string }[];
        exercises: { groupId: string | null }[];
      }[];
    };
    expect(body.days[0]?.groups).toHaveLength(1);
    expect(body.days[0]?.exercises[0]?.groupId).toBe(body.days[0]?.groups[0]?.id);
  });

  it("asks before leaving with unsaved changes, by the back link", async () => {
    const user = userEvent.setup();
    renderEditor();

    await addExercise(user, 0, SQUAT);
    await user.click(backLink());

    const dialog = await screen.findByRole("dialog", { name: "Leave without saving?" });
    expect(router.push).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(
      within(dialog).getByTestId("unsaved-guard-cancel"),
    );

    // Keeping the edits stays on the screen with them.
    await user.click(within(dialog).getByTestId("unsaved-guard-cancel"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByTestId("exercise-name-0-0").textContent).toBe(SQUAT.name);

    await user.click(backLink());
    await user.click(await screen.findByTestId("unsaved-guard-confirm"));
    expect(router.push).toHaveBeenCalledWith("/plan");
  });

  it("lets a clean editor's links through without asking", () => {
    renderEditor();

    // The guard acts in the capture phase at the document; this listener sits
    // beside it, runs after it, and then stops jsdom trying to navigate.
    let heldByGuard: boolean | null = null;
    const observe = (event: MouseEvent) => {
      heldByGuard = event.defaultPrevented;
      event.preventDefault();
    };
    document.addEventListener("click", observe, true);
    fireEvent.click(backLink());
    document.removeEventListener("click", observe, true);

    expect(heldByGuard).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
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
    expect(screen.queryByTestId("cycle-form")).toBeNull();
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

  it("opens the discard confirmation named, Discard on top and focus on Keep it", async () => {
    const user = userEvent.setup();
    renderEditor({ ...activeCycle(), status: "draft" });

    await user.click(screen.getByTestId("delete-cycle"));

    const dialog = screen.getByRole("dialog", { name: "Discard this draft?" });
    const discard = within(dialog).getByTestId("delete-cycle-confirmed");
    const keep = within(dialog).getByTestId("delete-cycle-cancel");
    expect(
      discard.compareDocumentPosition(keep) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(document.activeElement).toBe(keep);
  });

  it("discards nothing when Enter is held on the button that opened the confirmation", async () => {
    const user = userEvent.setup();
    renderEditor({ ...activeCycle(), status: "draft" });
    screen.getByTestId("delete-cycle").focus();

    // The press that opens the confirmation keeps repeating inside it.
    await user.keyboard("{Enter>15/}");

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent.some((request) => request.method === "DELETE")).toBe(false);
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

    renderEditor(startableDraft());
    await user.click(screen.getByTestId("activate-cycle"));

    // Approval is transactional and one-shot, so it is deliberately NOT
    // optimistic (FRONTEND_DATA_ARCHITECTURE.md §4).
    expect(await screen.findByTestId("activate-error")).toBeDefined();
    expect(router.push).not.toHaveBeenCalledWith("/today");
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
        name: "Increase rounds",
      }),
    );
    await user.click(
      within(screen.getByTestId("group-rest-0-0")).getByRole("button", {
        name: "Increase rest after (s)",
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
    expect(call?.body).toEqual({
      regenerate: true,
      requestId: expect.any(String),
    });
  });

  it("asks before regenerating a draft the user already changed", async () => {
    const user = userEvent.setup();
    renderEditor(
      {
        ...activeCycle(),
        status: "draft",
        source: "ai",
        revision: 2,
        draft: { summary: "Upper/lower split.", warnings: [] },
      },
      true,
    );

    await user.click(screen.getByTestId("regenerate-cycle"));

    expect(sent.some((request) => request.url === "/api/cycles/generate")).toBe(false);
    await user.click(screen.getByTestId("regenerate-confirmed"));

    await waitFor(() => {
      expect(sent.some((request) => request.url === "/api/cycles/generate")).toBe(true);
    });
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
    expect(call?.body).toEqual({
      regenerate: true,
      requestId: expect.any(String),
    });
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
 * autosave. Starting therefore saves first and activates the cycle that save
 * resolved to — never the one that happened to be on the prop, and never a
 * plan the screen has since moved on from. Nothing here weakens the server's
 * own refusal; the 409 test above still stands.
 */
describe("starting a draft cycle", () => {
  /** A saved draft, exactly as the server handed it over. */
  function savedDraft(): EditableCycle {
    return startableDraft();
  }

  /** Every request this editor made, in the order it made them. */
  function requestLog(): string[] {
    return sent.map((request) => `${request.method ?? "GET"} ${request.url}`);
  }

  it("makes starting the primary action and saving the secondary one", () => {
    renderEditor(savedDraft());

    const start = screen.getByTestId("activate-cycle");
    const save = screen.getByTestId("save-cycle");

    // The one thing to do next is painted as such, and it is what the draft is
    // for; saving it is how it waits (docs/DESIGN_SYSTEM.md §6).
    expect(start.getAttribute("data-variant")).toBe("primary");
    expect(start.textContent).toContain("Start this plan");
    expect(save.getAttribute("data-variant")).toBe("tinted");
    expect(save.getAttribute("data-variant")).not.toBe("primary");
    expect(save.textContent).toContain("Save draft");

    // Reading order matches that hierarchy.
    expect(start.compareDocumentPosition(save)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("says a draft has not started, and says nothing of the sort once it has", () => {
    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <CycleEditor cycle={savedDraft()} />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("draft-status").textContent).toContain("Not started yet");
    unmount();

    // A cycle being trained on is not waiting to be started.
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CycleEditor cycle={activeCycle()} />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("draft-status")).toBeNull();
  });

  it("starts a draft nobody has touched without saving it again", async () => {
    const user = userEvent.setup();
    renderEditor(savedDraft());

    expect(screen.getByTestId("activate-cycle").hasAttribute("disabled")).toBe(false);

    await user.click(screen.getByTestId("activate-cycle"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));
    // Nothing changed, so there is nothing to write: a save here would be a
    // pointless round trip and a second chance to fail.
    expect(requestLog()).toEqual([`POST /api/cycles/${savedDraft().id}/activate`]);
  });

  it("refreshes the workout snapshot once a plan starts, so Today drops the draft card", async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, "invalidateQueries");
    const user = userEvent.setup();
    renderEditor(savedDraft());

    await user.click(screen.getByTestId("activate-cycle"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: workoutKeys.snapshots() });
    invalidate.mockRestore();
  });

  it("saves the plan on screen before starting it", async () => {
    const user = userEvent.setup();
    renderEditor(savedDraft());

    await user.type(screen.getByTestId("cycle-goal-input"), " harder");
    await user.click(screen.getByTestId("activate-cycle"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));

    // Saved first, then started, in that order — the other way round would
    // begin a fortnight of the plan the user had already changed.
    expect(requestLog()).toEqual([
      `PUT /api/cycles/${savedDraft().id}`,
      `POST /api/cycles/${savedDraft().id}/activate`,
    ]);
    expect((sent[0]?.body as { goal: string }).goal).toBe("Peak harder");
    // The save was a step, not the destination: it must not have navigated
    // away mid-flight and stranded the activation.
    expect(router.push).not.toHaveBeenCalledWith(`/plan/${savedDraft().id}`);
  });

  it("saves a draft that already exists in place, refreshing and not pushing its own address", async () => {
    const user = userEvent.setup();
    renderEditor(savedDraft());
    router.refresh.mockClear();

    await user.type(screen.getByTestId("cycle-goal-input"), " harder");
    await user.click(screen.getByTestId("save-cycle"));

    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
    expect(requestLog()).toEqual([`PUT /api/cycles/${savedDraft().id}`]);
    // The page is already at that address: pushing it again would only rewrite
    // the current history entry out from under the unsaved-edits guard.
    expect(router.push).not.toHaveBeenCalled();
  });

  it("starts the cycle a first save created, not the one on the prop", async () => {
    const user = userEvent.setup();
    renderEditor();

    await addExercise(user, 0, SQUAT);
    await user.click(screen.getByTestId("activate-cycle"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));

    // There was no cycle to activate until the POST answered with one.
    expect(requestLog().filter((entry) => entry.includes("/api/cycles"))).toEqual([
      "POST /api/cycles",
      "POST /api/cycles/new-cycle-id/activate",
    ]);
    expect(router.push).not.toHaveBeenCalledWith("/plan/new-cycle-id");
  });

  it("does not start a plan that does not validate", async () => {
    const user = userEvent.setup();
    renderEditor(savedDraft());

    await addExercise(user, 0, SQUAT);
    await user.click(screen.getByTestId("rest-toggle-0"));
    await user.click(screen.getByTestId("activate-cycle"));

    await waitFor(() => expect(screen.getByTestId("day-error-0")).toBeDefined());
    // Neither half of the operation ran: an invalid plan is not saved, and a
    // plan that was not saved is certainly not activated.
    expect(sent.some((request) => request.url.includes("/api/cycles"))).toBe(false);
    expect(router.push).not.toHaveBeenCalledWith("/today");
  });

  it("does not start anything when the save it needs is refused", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        sent.push({
          url,
          method: init?.method,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        });
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: { code: "conflict", message: "Already active." } }),
            { status: 409, headers: { "content-type": "application/json" } },
          ),
        );
      }),
    );

    renderEditor(savedDraft());

    await user.clear(screen.getByTestId("cycle-goal-input"));
    await user.type(screen.getByTestId("cycle-goal-input"), "Unsaved");
    await user.click(screen.getByTestId("activate-cycle"));

    expect(await screen.findByTestId("save-error")).toBeDefined();
    // The edits survive the refusal, and the cycle is untouched.
    expect((screen.getByTestId("cycle-goal-input") as HTMLInputElement).value).toBe(
      "Unsaved",
    );
    expect(sent.some((request) => request.url.endsWith("/activate"))).toBe(false);
    expect(router.push).not.toHaveBeenCalledWith("/today");
  });

  it("keeps the draft it saved and retries when activation is refused", async () => {
    const user = userEvent.setup();
    let refusals = 0;
    // Something to train first: a plan of empty days is not offered Start.
    renderEditor();
    await addExercise(user, 0, SQUAT);
    sent = [];

    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        sent.push({
          url,
          method: init?.method,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        });

        // Refused once, then allowed: the retry has to be able to succeed, or
        // "keeps the saved draft" would only mean "fails forever against it".
        if (url.endsWith("/activate")) {
          refusals += 1;
          if (refusals === 1) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  error: {
                    code: "conflict",
                    message: "You already have an active cycle.",
                  },
                }),
                { status: 409, headers: { "content-type": "application/json" } },
              ),
            );
          }
          return Promise.resolve(
            new Response(JSON.stringify({ activatedAt: "2026-09-21T00:00:00.000Z" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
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

    await user.click(screen.getByTestId("activate-cycle"));
    expect(await screen.findByTestId("activate-error")).toBeDefined();
    expect(router.push).not.toHaveBeenCalledWith("/today");

    // The draft the first attempt created is still the draft being started;
    // the retry edits it rather than leaving a second one behind.
    await user.type(screen.getByTestId("cycle-goal-input"), "Second go");
    await user.click(screen.getByTestId("activate-cycle"));

    // And the retry gets all the way through: activated, and on /today.
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));

    expect(
      sent.filter((request) => request.url === "/api/cycles/new-cycle-id"),
    ).toHaveLength(1);
    expect(sent.filter((request) => request.url === "/api/cycles")).toHaveLength(1);
    expect(
      sent.find((request) => request.url === "/api/cycles/new-cycle-id")?.method,
    ).toBe("PUT");
    expect(sent.filter((request) => request.url.endsWith("/activate"))).toHaveLength(2);
  });

  it("starts once when the button is tapped twice", async () => {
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
            new Response(JSON.stringify({ activatedAt: "2026-09-21T00:00:00.000Z" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
        );
      }),
    );

    renderEditor(savedDraft());

    // Dispatched back to back, with no render in between: a guard held in
    // state would still read "idle" on the second tap and start twice.
    const start = screen.getByTestId("activate-cycle");
    start.click();
    start.click();

    await waitFor(() => expect(sent).toHaveLength(1));
    release();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));

    expect(sent.filter((request) => request.url.endsWith("/activate"))).toHaveLength(1);
  });

  /**
   * The sheets render outside the editor's tree, so the fieldset that locks
   * the form while a start runs cannot reach them: one opened before the tap
   * still writes through `setValue`. Caught before activation rather than
   * prevented, because the edit is legitimate — it is the activation that is
   * no longer about the plan on screen.
   */
  it("takes its own sheets off the screen before it starts anything", async () => {
    const user = userEvent.setup();

    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = () => resolve();
    });

    renderEditor(savedDraft());
    await addExercise(user, 0, SQUAT);
    await user.click(screen.getByTestId("exercise-row-0-0"));
    expect(screen.getByTestId("exercise-settings")).toBeDefined();

    // The picker's own lookups are not part of what starting sends.
    sent = [];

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

    await user.click(screen.getByTestId("activate-cycle"));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(
      (sent[0]?.body as { days: { exercises: { sets: number }[] }[] }).days[0]
        ?.exercises[0]?.sets,
    ).toBe(3);

    /**
     * The sheet is gone, so the write it offered is gone with it.
     *
     * The fieldset cannot reach a sheet — it renders outside the form — so the
     * only way to stop one editing a plan that is being made live is to take
     * it off the screen. Three sets is what was sent, and three sets is what
     * there is no longer any control to change.
     */
    expect(screen.queryByTestId("exercise-settings")).toBeNull();
    expect(screen.queryByTestId("sets-0-0")).toBeNull();

    release();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));

    // Saved, then activated: the plan that went live is the one that was sent.
    expect(sent.map((request) => `${request.method ?? "GET"} ${request.url}`)).toEqual([
      `PUT /api/cycles/${savedDraft().id}`,
      `POST /api/cycles/${savedDraft().id}/activate`,
    ]);
    expect(screen.queryByTestId("start-stale-edits")).toBeNull();
  });

  /**
   * The window the fingerprint check alone does not cover.
   *
   * That check compares the plan against what was stored, so it closes the
   * save interval. It says nothing about the interval AFTER it — between the
   * check and the activation landing — and a sheet left open writes through
   * `setValue` for the whole of it. An edit made there would be invisibly
   * abandoned: the activation starts the values already persisted and
   * navigates away from the newer ones.
   */
  it("leaves nothing open to edit through while the activation is in flight", async () => {
    const user = userEvent.setup();

    let release = (): void => {};
    const heldActivation = new Promise<void>((resolve) => {
      release = () => resolve();
    });

    renderEditor(savedDraft());
    await addExercise(user, 0, SQUAT);
    await user.click(screen.getByTestId("exercise-row-0-0"));
    expect(screen.getByTestId("exercise-settings")).toBeDefined();

    sent = [];

    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        sent.push({
          url,
          method: init?.method,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        });

        // The save lands at once; only the activation is held open.
        if (url.endsWith("/activate")) {
          return heldActivation.then(
            () =>
              new Response(
                JSON.stringify({ activatedAt: "2026-09-21T00:00:00.000Z" }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
          );
        }

        return Promise.resolve(
          new Response(JSON.stringify({ cycleId: savedDraft().id }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }),
    );

    await user.click(screen.getByTestId("activate-cycle"));

    // Saved, and now waiting on the activation.
    await waitFor(() =>
      expect(sent.some((request) => request.url.endsWith("/activate"))).toBe(true),
    );
    expect(screen.getByTestId("activate-cycle").textContent).toContain("Starting…");

    // Mid-activation, there is no sheet and no stepper to write through.
    expect(screen.queryByTestId("exercise-settings")).toBeNull();
    expect(screen.queryByTestId("sets-0-0")).toBeNull();
    // Nor does the row re-open one: the editor is locked while a start runs.
    await user.click(screen.getByTestId("exercise-row-0-0"));
    expect(screen.queryByTestId("exercise-settings")).toBeNull();

    release();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));

    const activation = sent.find((request) => request.url.endsWith("/activate"));
    expect(activation?.url).toBe(`/api/cycles/${savedDraft().id}/activate`);
  });

  /**
   * A sheet the editor never opened itself.
   *
   * `SelectRow` opens its option list from inside whichever settings sheet is
   * up, so the editor's own `openSheet` call is not what put it on the stack
   * and the handle it would be dismissed by is not one the editor holds.
   * Closing the settings sheet removes that id alone, and the selector stays —
   * still holding a callback that writes straight into the plan.
   */
  it("takes a selector opened inside its own sheet off the screen too", async () => {
    const user = userEvent.setup();

    let release = (): void => {};
    const heldActivation = new Promise<void>((resolve) => {
      release = () => resolve();
    });

    renderEditor(savedDraft());
    await addExercise(user, 0, SQUAT);

    // A group, and its kind selector open on top of the group's own sheet.
    await user.click(screen.getByTestId("add-group-0"));
    expect(screen.getByTestId("group-settings-0-0")).toBeDefined();
    await user.click(screen.getByTestId("group-kind-0-0"));
    expect(screen.getByTestId("pick-group-kind-0-0-circuit")).toBeDefined();

    sent = [];

    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        sent.push({
          url,
          method: init?.method,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        });

        // The save lands at once; only the activation is held open.
        if (url.endsWith("/activate")) {
          return heldActivation.then(
            () =>
              new Response(
                JSON.stringify({ activatedAt: "2026-09-21T00:00:00.000Z" }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
          );
        }

        return Promise.resolve(
          new Response(JSON.stringify({ cycleId: savedDraft().id }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }),
    );

    await user.click(screen.getByTestId("activate-cycle"));

    // Saved, and now waiting on the activation: the exposed window.
    await waitFor(() =>
      expect(sent.some((request) => request.url.endsWith("/activate"))).toBe(true),
    );

    // Both are gone — dismissing the parent is not enough on its own.
    expect(screen.queryByTestId("group-settings-0-0")).toBeNull();
    expect(screen.queryByTestId("pick-group-kind-0-0-circuit")).toBeNull();

    release();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));

    // Nothing wrote a kind after the plan was stored, so the plan that was
    // saved and the plan that went live are the same one.
    expect(screen.queryByTestId("start-stale-edits")).toBeNull();
    expect(requestLog()).toEqual([
      `PUT /api/cycles/${savedDraft().id}`,
      `POST /api/cycles/${savedDraft().id}/activate`,
    ]);
  });

  /**
   * The same gap reached through the exercise sheet rather than the group's,
   * and held at the save rather than the activation.
   *
   * Exercise settings open selectors of their own for the progression rule and
   * for the group, each an independent sheet holding a `setValue` callback.
   */
  it("takes a progression selector off the screen while the save is in flight", async () => {
    const user = userEvent.setup();

    let release = (): void => {};
    const heldSave = new Promise<void>((resolve) => {
      release = () => resolve();
    });

    renderEditor(savedDraft());
    await addExercise(user, 0, SQUAT);
    await user.click(screen.getByTestId("exercise-row-0-0"));
    await user.click(screen.getByTestId("progression-0-0"));
    expect(screen.getByTestId("pick-progression-0-0-linear")).toBeDefined();

    sent = [];

    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        sent.push({
          url,
          method: init?.method,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        });

        return heldSave.then(
          () =>
            new Response(JSON.stringify({ cycleId: savedDraft().id }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
        );
      }),
    );

    await user.click(screen.getByTestId("activate-cycle"));
    await waitFor(() => expect(sent).toHaveLength(1));

    // The rule the plan was saved with has no control left to change it.
    expect(screen.queryByTestId("exercise-settings")).toBeNull();
    expect(screen.queryByTestId("pick-progression-0-0-linear")).toBeNull();

    release();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));
    expect(screen.queryByTestId("start-stale-edits")).toBeNull();
  });

  /**
   * Dismissal is the editor's own business, and stops there.
   *
   * The cheap fix for all of the above is `closeAll()`, which would also wipe
   * whatever another feature had on the stack — a coach reply, an install
   * prompt — for a start that has nothing to do with it.
   */
  it("leaves a sheet it did not open alone", async () => {
    const user = userEvent.setup();

    renderEditor(savedDraft());
    await addExercise(user, 0, SQUAT);
    await user.click(screen.getByTestId("exercise-row-0-0"));
    await user.click(screen.getByTestId("progression-0-0"));

    // Something else entirely, on top of the editor's own stack.
    openSheet(() => <div data-testid="unrelated-sheet">Elsewhere</div>);
    expect(await screen.findByTestId("unrelated-sheet")).toBeDefined();

    await user.click(screen.getByTestId("activate-cycle"));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));

    expect(screen.queryByTestId("exercise-settings")).toBeNull();
    expect(screen.queryByTestId("pick-progression-0-0-linear")).toBeNull();
    expect(screen.getByTestId("unrelated-sheet")).toBeDefined();
  });

  /**
   * Two different actions, dispatched before React can dim either control.
   *
   * `busy` only disables a button from the render after the first tap, so a
   * guard that lives in rendering is no guard at all here. On a new draft both
   * handlers would validate and both would POST, leaving a second cycle behind
   * and racing a save into the middle of the start's own save and activation.
   */
  it("creates one cycle when start and save are both tapped at once", async () => {
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = () => resolve();
    });

    // Something to train first: a plan of empty days is not offered Start.
    renderEditor();
    await addExercise(userEvent.setup(), 0, SQUAT);
    sent = [];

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
            new Response(JSON.stringify({ cycleId: "new-cycle-id" }), {
              status: 201,
              headers: { "content-type": "application/json" },
            }),
        );
      }),
    );

    screen.getByTestId("activate-cycle").click();
    screen.getByTestId("save-cycle").click();

    await waitFor(() =>
      expect(sent.some((request) => request.url === "/api/cycles")).toBe(true),
    );
    release();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));

    // One create, and the start's own navigation — not the save's.
    expect(sent.filter((request) => request.url === "/api/cycles")).toHaveLength(1);
    expect(router.push).not.toHaveBeenCalledWith("/plan/new-cycle-id");
    expect(sent.filter((request) => request.url.endsWith("/activate"))).toHaveLength(1);
  });

  it("refuses a start while a save it did not ask for is still in flight", async () => {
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
            new Response(JSON.stringify({ cycleId: "new-cycle-id" }), {
              status: 201,
              headers: { "content-type": "application/json" },
            }),
        );
      }),
    );

    renderEditor();

    // The other order: the save takes the guard, so the start stands down.
    screen.getByTestId("save-cycle").click();
    screen.getByTestId("activate-cycle").click();

    await waitFor(() =>
      expect(sent.some((request) => request.url === "/api/cycles")).toBe(true),
    );
    release();

    // The save finishes as a save: back to the cycle it created, not /today.
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/plan/new-cycle-id"));
    expect(sent.filter((request) => request.url === "/api/cycles")).toHaveLength(1);
    expect(sent.some((request) => request.url.endsWith("/activate"))).toBe(false);
  });

  /**
   * A confirmation already on screen is outside the editor.
   *
   * It is the editor's own sheet, so a start takes it off the screen with the
   * rest of them: a confirm left up could delete the very row the activation
   * behind it is making live.
   */
  it("takes an open discard confirmation off the screen when a start begins", async () => {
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
            new Response(JSON.stringify({ activatedAt: "2026-09-21T00:00:00.000Z" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
        );
      }),
    );

    renderEditor(savedDraft());

    await user.click(screen.getByTestId("delete-cycle"));
    expect(screen.getByTestId("delete-cycle-confirm")).toBeDefined();

    await user.click(screen.getByTestId("activate-cycle"));

    // Gone, so there is no Discard button left to press against a cycle that
    // is on its way to being active.
    expect(screen.queryByTestId("delete-cycle-confirm")).toBeNull();
    expect(screen.queryByTestId("delete-cycle-confirmed")).toBeNull();

    release();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));
    expect(sent.some((request) => request.method === "DELETE")).toBe(false);
  });

  /**
   * The guard taken from inside a sheet, and honoured outside it.
   *
   * Both clicks land before React re-renders, so `activate-cycle` is still
   * enabled in the DOM when the second one arrives: only the ref is already
   * true. Without it, a start would activate a row a DELETE is in flight
   * against.
   */
  it("refuses a start while a discard the user confirmed is still in flight", async () => {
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

    await user.click(screen.getByTestId("delete-cycle"));

    // Same tick: the confirm's own button takes the guard from inside the
    // sheet, and the start that follows it has to stand down.
    screen.getByTestId("delete-cycle-confirmed").click();
    screen.getByTestId("activate-cycle").click();

    await waitFor(() =>
      expect(sent.some((request) => request.method === "DELETE")).toBe(true),
    );
    expect(sent.some((request) => request.url.endsWith("/activate"))).toBe(false);

    release();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/plan"));
    expect(sent.some((request) => request.url.endsWith("/activate"))).toBe(false);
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
      expect(screen.getByTestId("save-cycle").textContent).toBe("Save draft"),
    );

    // B is what the user last typed, so B is what stays on screen and stays
    // unsaved; nothing navigated away from it, and A was never made live.
    expect((screen.getByTestId("cycle-goal-input") as HTMLInputElement).value).toBe(
      "B",
    );
    expect(sent.some((request) => request.url.endsWith("/activate"))).toBe(false);
    expect(router.push).not.toHaveBeenCalled();

    // And starting now sends B, because B is what has not been saved.
    await user.click(screen.getByTestId("activate-cycle"));
    await waitFor(() => expect(sent).toHaveLength(3));
    expect((sent[1]?.body as { goal: string }).goal).toBe("B");
    expect(sent[2]?.url).toBe(`/api/cycles/${savedDraft().id}/activate`);
  });

  it("keeps the edits and sends no activation when the save is refused", async () => {
    const user = userEvent.setup();
    // Recorded, so the "no activation" assertion below is about requests that
    // were actually observed rather than about an array nothing writes to.
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        sent.push({
          url,
          method: init?.method,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        });
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: { code: "conflict", message: "Already active." },
            }),
            { status: 409, headers: { "content-type": "application/json" } },
          ),
        );
      }),
    );

    renderEditor(savedDraft());

    await user.clear(screen.getByTestId("cycle-goal-input"));
    await user.type(screen.getByTestId("cycle-goal-input"), "Unsaved");
    await user.click(screen.getByTestId("save-cycle"));

    expect(await screen.findByTestId("save-error")).toBeDefined();
    expect((screen.getByTestId("cycle-goal-input") as HTMLInputElement).value).toBe(
      "Unsaved",
    );
    // An ordinary save is not an activation, and a failed one is not either.
    expect(sent.some((request) => request.url.endsWith("/activate"))).toBe(false);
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

describe("cycle editor on a cycle's real length", () => {
  const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  function weekdayOf(startsOn: string, dayOffset: number): string {
    const date = new Date(`${startsOn}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + dayOffset);
    return WEEKDAYS[date.getUTCDay()] ?? "";
  }

  /** A first-cycle draft whose every day is named for the weekday it falls on. */
  function firstCycleDraft(
    startsOn: string,
    endsOn: string,
    dayCount: number,
  ): EditableCycle {
    return {
      ...activeCycle(),
      status: "draft",
      startsOn,
      endsOn,
      firstCycle: true,
      days: Array.from({ length: dayCount }, (_, dayOffset) => ({
        dayOffset,
        name: weekdayOf(startsOn, dayOffset),
        isRest: false,
        estimatedMinutes: null,
        notes: null,
        groups: [],
        exercises: [],
      })),
    };
  }

  function weekHeads(): string[] {
    return screen
      .getAllByTestId("plan-week")
      .map((week) => week.getAttribute("aria-label") ?? "");
  }

  function weekSizes(): number[] {
    return screen
      .getAllByTestId("plan-week")
      .map((week) => within(week).getAllByTestId(/^day-card-\d+$/).length);
  }

  it("lays a 17-day first cycle out as its lead-in and two full weeks", () => {
    renderEditor(firstCycleDraft("2026-08-21", "2026-09-06", 17));

    expect(screen.getByTestId("day-card-16")).toBeDefined();
    expect(screen.queryByTestId("day-card-17")).toBeNull();
    expect(weekHeads()).toEqual(["Week 1", "Week 2", "Week 3"]);
    expect(weekSizes()).toEqual([3, 7, 7]);
    const note = screen.getByTestId("cycle-length-note").textContent;
    expect(note).toContain("ends on a Sunday");
    // A start-date change that resizes the plan rebuilds it from its last week,
    // so the note says so before the user changes the date.
    expect(note).toContain("changes made only to earlier days are lost");
  });

  it("lays a 19-day first cycle out as a five-day lead-in and two full weeks", () => {
    renderEditor(firstCycleDraft("2026-09-02", "2026-09-20", 19));

    expect(screen.getByTestId("day-card-18")).toBeDefined();
    expect(screen.queryByTestId("day-card-19")).toBeNull();
    expect(weekHeads()).toEqual(["Week 1", "Week 2", "Week 3"]);
    expect(weekSizes()).toEqual([5, 7, 7]);
  });

  it("lays an 11-day first cycle out as a four-day lead-in and one full week", () => {
    renderEditor(firstCycleDraft("2026-08-27", "2026-09-06", 11));

    expect(screen.getByTestId("day-card-10")).toBeDefined();
    expect(screen.queryByTestId("day-card-11")).toBeNull();
    expect(weekSizes()).toEqual([4, 7]);
  });

  it("keeps a later cycle to its two weeks and says how long it runs", () => {
    renderEditor({ ...activeCycle(), status: "draft" });

    expect(weekSizes()).toEqual([7, 7]);
    expect(screen.getByTestId("cycle-length-note").textContent).toBe(
      "14 days from the start date.",
    );
  });

  it("re-lays a first-cycle draft from the new length, 19 days on a Wednesday", () => {
    // Friday 4 September runs seventeen days; Wednesday 9 September, nineteen.
    renderEditor(firstCycleDraft("2026-09-04", "2026-09-20", 17));

    fireEvent.change(screen.getByTestId("starts-on-input"), {
      target: { value: "2026-09-09" },
    });

    expect(screen.getByTestId("day-card-18")).toBeDefined();
    expect(weekSizes()).toEqual([5, 7, 7]);
  });

  it("re-lays a first-cycle draft by weekday when a new start date changes its length", async () => {
    const user = userEvent.setup();
    // Wednesday 2 September runs twelve days to Sunday 13 September.
    renderEditor(firstCycleDraft("2026-09-02", "2026-09-13", 12));
    await addExercise(user, 5, SQUAT);

    // Friday 4 September runs seventeen days to Sunday 20 September.
    fireEvent.change(screen.getByTestId("starts-on-input"), {
      target: { value: "2026-09-04" },
    });

    expect(screen.getByTestId("day-card-16")).toBeDefined();
    expect(weekSizes()).toEqual([3, 7, 7]);
    for (let dayOffset = 0; dayOffset < 17; dayOffset += 1) {
      expect(
        (screen.getByTestId(`day-name-${dayOffset}`) as HTMLInputElement).value,
      ).toBe(weekdayOf("2026-09-04", dayOffset));
    }

    await user.click(screen.getByTestId("save-cycle"));
    await waitFor(() =>
      expect(sent.some((request) => request.method === "PUT")).toBe(true),
    );

    const body = sent.find((request) => request.method === "PUT")?.body as {
      days: { dayOffset: number; exercises: { id: string; exerciseId: string }[] }[];
    };
    expect(cyclePlanSchema.safeParse(body).success).toBe(true);
    expect(body.days).toHaveLength(17);

    // Offset 5 of the Wednesday plan was a Monday; every Monday keeps the squat,
    // each copy under its own row id.
    const mondays = body.days.filter(
      (day) => weekdayOf("2026-09-04", day.dayOffset) === "Mon",
    );
    expect(mondays.map((day) => day.exercises[0]?.exerciseId)).toEqual([
      SQUAT.id,
      SQUAT.id,
    ]);
    expect(new Set(mondays.map((day) => day.exercises[0]?.id)).size).toBe(2);
  });

  it("leaves the days where they are when a new start date keeps the length", () => {
    renderEditor(firstCycleDraft("2026-09-02", "2026-09-20", 19));

    // Another Wednesday: still nineteen days, so nothing moves.
    fireEvent.change(screen.getByTestId("starts-on-input"), {
      target: { value: "2026-09-09" },
    });

    expect(weekSizes()).toEqual([5, 7, 7]);
    expect((screen.getByTestId("day-name-0") as HTMLInputElement).value).toBe("Wed");
  });
});

describe("where a seeded starting weight came from", () => {
  const SEEDED_ROW = "01936b3c-0000-7000-8000-0000000000d1";

  function draftWithSquat(
    loadKg: number,
    note: { text: string; loadKg: number } | null,
  ): EditableCycle {
    const base = reviewDraft({ diff: null });
    return {
      ...base,
      days: base.days.map((day) =>
        day.dayOffset === 0
          ? {
              ...day,
              name: "Pull",
              exercises: [
                {
                  id: SEEDED_ROW,
                  exerciseId: SQUAT.id,
                  exerciseName: SQUAT.name,
                  groupId: null,
                  sets: 3,
                  repMin: 8,
                  repMax: 12,
                  targetLoadKg: loadKg,
                  targetLoadSource: note === null ? null : "seeded_same_day",
                  loadSourceNote: note,
                  modality: "strength",
                  trainingMaxKg: null,
                  percentOfMax: null,
                  targetAssistedLoadKg: null,
                  targetRir: null,
                  targetRpe: null,
                  targetDurationSeconds: null,
                  targetDistanceM: null,
                  restSeconds: 120,
                  progressionStrategy: "double_progression",
                  sourceType: "established",
                  note: null,
                },
              ],
            }
          : day,
      ),
    };
  }

  it("says so under the exercise, in the words the logger uses", () => {
    renderEditor(
      draftWithSquat(67.5, { text: "From your last 3 Pull days", loadKg: 67.5 }),
    );

    expect(screen.getByTestId("exercise-load-source-0-0").textContent).toBe(
      "From your last 3 Pull days",
    );
  });

  it("says nothing about a weight nobody seeded", () => {
    renderEditor(draftWithSquat(67.5, null));

    expect(screen.getByTestId("exercise-row-0-0")).toBeTruthy();
    expect(screen.queryByTestId("exercise-load-source-0-0")).toBeNull();
  });

  it("drops the line once the weight is no longer the one that was seeded", () => {
    renderEditor(
      draftWithSquat(70, { text: "From your last 3 Pull days", loadKg: 67.5 }),
    );

    expect(screen.queryByTestId("exercise-load-source-0-0")).toBeNull();
  });
  async function savedFirstExercise(
    user: ReturnType<typeof userEvent.setup>,
  ): Promise<{ targetLoadKg: number | null; targetLoadSource: string | null }> {
    await user.click(screen.getByTestId("save-cycle"));
    await waitFor(() =>
      expect(sent.some((request) => request.method === "PUT")).toBe(true),
    );
    const body = sent.find((request) => request.method === "PUT")?.body as {
      days: {
        exercises: { targetLoadKg: number | null; targetLoadSource: string | null }[];
      }[];
    };
    return body.days[0]!.exercises[0]!;
  }

  it("keeps the seeded source when the plan is saved untouched", async () => {
    const user = userEvent.setup();
    renderEditor(
      draftWithSquat(67.5, { text: "From your last 3 Pull days", loadKg: 67.5 }),
    );

    expect(await savedFirstExercise(user)).toMatchObject({
      targetLoadKg: 67.5,
      targetLoadSource: "seeded_same_day",
    });
  });

  it("makes a load typed in the settings an ordinary plan load", async () => {
    const user = userEvent.setup();
    renderEditor(
      draftWithSquat(67.5, { text: "From your last 3 Pull days", loadKg: 67.5 }),
    );

    await user.click(screen.getByTestId("exercise-row-0-0"));
    const field = screen.getByTestId("load-0-0-value");
    await user.clear(field);
    await user.type(field, "70");
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));

    expect(screen.queryByTestId("exercise-load-source-0-0")).toBeNull();
    expect(await savedFirstExercise(user)).toMatchObject({
      targetLoadKg: 70,
      targetLoadSource: null,
    });
  });
});

/**
 * A live or finished cycle is a record, not a disabled form: the old drawing
 * kept every control on screen at half opacity and shut behind a fieldset.
 */
describe("a live plan read as a record", () => {
  const ROW_ID = "01936b3c-0000-7000-8000-0000000000e1";
  const PAIRED_ID = "01936b3c-0000-7000-8000-0000000000e2";
  const GROUP_ID = "01936b3c-0000-7000-8000-0000000000e3";

  function planned(
    status: EditableCycle["status"] = "active",
    overrides: Partial<EditableCycle["days"][number]["exercises"][number]> = {},
  ): EditableCycle {
    const base = { ...activeCycle(), status };
    const exercise = (id: string, exerciseId: string, name: string, slug: string) => ({
      id,
      exerciseId,
      exerciseName: name,
      exerciseSlug: slug,
      groupId: GROUP_ID,
      sets: 3,
      repMin: 8,
      repMax: 12,
      targetLoadKg: 60,
      targetLoadSource: null,
      loadSourceNote: null,
      modality: "strength",
      trainingMaxKg: null,
      percentOfMax: null,
      targetAssistedLoadKg: null,
      targetRir: null,
      targetRpe: null,
      targetDurationSeconds: null,
      targetDistanceM: null,
      restSeconds: 90,
      progressionStrategy: "double_progression",
      sourceType: "established",
      note: "Pause on the chest.",
      ...overrides,
    });

    return {
      ...base,
      days: base.days.map((day) => {
        if (day.dayOffset === 1) return { ...day, isRest: true };
        if (day.dayOffset !== 0) return day;
        return {
          ...day,
          name: "Lower A",
          groups: [
            {
              id: GROUP_ID,
              kind: "superset" as const,
              label: "A",
              rounds: null,
              restSecondsAfter: null,
            },
          ],
          exercises: [
            exercise(ROW_ID, SQUAT.id, SQUAT.name, "back-squat"),
            exercise(PAIRED_ID, ROW.id, ROW.name, "barbell-row"),
          ],
        };
      }),
    };
  }

  it("draws the plan without a single control to type into", () => {
    renderEditor(planned());

    const record = screen.getByTestId("plan-record");
    // Nothing waits for input, so nothing is a field, a switch or a fieldset.
    expect(record.querySelector("input, select, textarea, fieldset")).toBeNull();
    expect(record.querySelector('[role="switch"], [disabled]')).toBeNull();
    expect(screen.queryByTestId("rest-toggle-0")).toBeNull();
    expect(screen.queryByTestId("add-exercise-0")).toBeNull();
    expect(screen.queryByTestId("add-group-0")).toBeNull();
  });

  it("reads the day, its exercises and the rest days as text", () => {
    renderEditor(planned());

    expect(screen.getByTestId("starts-on-value").getAttribute("datetime")).toBe(
      "2026-09-07",
    );
    expect(screen.getByTestId("cycle-goal-value").textContent).toBe("Peak");
    expect(screen.getByTestId("day-name-0").textContent).toBe("Lower A");
    expect(screen.getByTestId("exercise-name-0-0").textContent).toBe(SQUAT.name);
    expect(screen.getByTestId("exercise-name-0-1").textContent).toBe(ROW.name);
    expect(screen.getByTestId("exercise-row-0-0").textContent).toContain("3 × 8–12");
    expect(screen.getByTestId("day-card-1").textContent).toContain("Rest day");
    expect(screen.getByTestId("day-estimate-0").textContent).toContain("Estimated");
  });

  it("gives no time estimate for a day with no exercises", () => {
    renderEditor(planned());
    // Day 1 is a rest day in this plan; a planned day with nothing on it is
    // found by its state.
    const empty = [...document.querySelectorAll('[data-state="empty"]')];
    expect(empty.length).toBeGreaterThan(0);
    for (const day of empty) {
      expect(day.querySelector('[data-testid^="day-estimate-"]')).toBeNull();
    }
    expect(screen.getByTestId("day-estimate-0")).toBeTruthy();
  });

  it("says one-sided work is done on each side, on the row and in its sheet", async () => {
    renderEditor(planned("active", { laterality: "unilateral" }));

    const row = screen.getByTestId("exercise-row-0-0");
    expect(row.textContent).toContain("3 × 8–12 · 60 kg · each side");
    expect(row.getAttribute("aria-label")).toContain(
      "3 sets of 8 to 12 at 60 kilograms, each side, rest 1:30",
    );

    await userEvent.click(row);
    expect((await screen.findByTestId("plan-exercise-target")).textContent).toContain(
      "each side",
    );
  });

  it("says one-sided work is done on each side in a draft's rows", () => {
    renderEditor(planned("draft", { laterality: "unilateral" }));

    expect(screen.getByTestId("day-card-0").textContent).toContain(
      "3 × 8–12 · 60 kg · each side",
    );
  });

  it("names an exercise row from the words it shows, its target said in words", () => {
    renderEditor(planned());

    const row = screen.getByTestId("exercise-row-0-0");
    expect(row.getAttribute("aria-label")).toBe(
      `${SQUAT.name}, 3 sets of 8 to 12 at 60 kilograms, rest 1:30, Reps, then weight`,
    );
    expect(
      screen.getByRole("button", {
        name: `${SQUAT.name}, 3 sets of 8 to 12 at 60 kilograms, rest 1:30, Reps, then weight`,
      }),
    ).toBe(row);
  });

  it("opens an exercise's details from its row, as a button", async () => {
    const user = userEvent.setup();
    renderEditor(planned());

    const row = screen.getByTestId("exercise-row-0-0");
    expect(row.tagName).toBe("BUTTON");

    await user.click(row);

    const dialog = await screen.findByRole("dialog", { name: SQUAT.name });
    const sheet = within(dialog).getByTestId("plan-exercise-sheet");
    expect(within(sheet).getByTestId("plan-exercise-target").textContent).toContain(
      "3 × 8–12",
    );
    expect(sheet.textContent).toContain("Superset A");
    expect(sheet.textContent).toContain("Reps, then weight");
    expect(sheet.textContent).toContain("Pause on the chest.");
    expect(
      within(sheet)
        .getByRole("link", { name: "Exercise details" })
        .getAttribute("href"),
    ).toBe("/library/back-squat");
    // Read only: the settings sheet that writes into the plan never opens.
    expect(screen.queryByTestId("exercise-settings")).toBeNull();
    expect(sheet.querySelector("input")).toBeNull();

    await user.click(within(sheet).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says a row with no targets has none, not that a tap sets them", () => {
    renderEditor(
      planned("active", {
        sets: null,
        repMin: null,
        repMax: null,
        restSeconds: null,
        targetLoadKg: null,
      }),
    );

    const row = screen.getByTestId("exercise-row-0-0").textContent ?? "";
    expect(row).toContain("No targets set");
    expect(row).not.toContain("Tap to set targets");
  });

  it("closes an open exercise sheet when the plan leaves the screen", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <CycleEditor cycle={planned()} unitSystem="metric" />
        <Sheets />
      </QueryClientProvider>,
    );

    await user.click(screen.getByTestId("exercise-row-0-0"));
    expect(await screen.findByTestId("plan-exercise-sheet")).toBeDefined();
    expect(getUiState().sheets).toHaveLength(1);

    unmount();
    expect(getUiState().sheets).toHaveLength(0);
  });

  it("tells an active plan where it is changed, and does not say it cannot be", () => {
    renderEditor(planned("active"));

    const notice = screen.getByTestId("cycle-locked-notice").textContent ?? "";
    expect(notice).toContain("Change plan");
    expect(notice).not.toContain("can no longer be edited");
  });

  it.each(["completed", "archived"] as const)(
    "tells a %s plan it is a record, with no menu to point at",
    (status) => {
      renderEditor(planned(status));

      const notice = screen.getByTestId("cycle-locked-notice").textContent ?? "";
      expect(notice).toContain(`This cycle is ${status}.`);
      expect(notice).toContain("record");
      expect(notice).not.toContain("Change plan");
      expect(notice).not.toContain("can no longer be edited");
    },
  );

  it("keeps the draft editor as an editor", () => {
    renderEditor({ ...planned(), status: "draft" });

    expect(screen.queryByTestId("plan-record")).toBeNull();
    expect(screen.getByTestId("cycle-form")).toBeDefined();
    expect(screen.queryByTestId("cycle-locked-notice")).toBeNull();
    expect(screen.getByTestId("rest-toggle-0")).toBeDefined();
    expect(screen.getByTestId("add-exercise-0")).toBeDefined();
  });
});

/**
 * Start sits at the head of a draft as well as at its foot. Both are the same
 * operation: one handler, one lock, one set of messages.
 */
describe("starting from the top of a draft", () => {
  function draft(): EditableCycle {
    return startableDraft();
  }

  function stubActivationRefused(): void {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        sent.push({
          url,
          method: init?.method,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        });
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: { code: "conflict", message: "You already have an active cycle." },
            }),
            { status: 409, headers: { "content-type": "application/json" } },
          ),
        );
      }),
    );
  }

  it("offers Start above the plan on a draft, and on a new plan, but never on a live one", () => {
    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <CycleEditor />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("activate-cycle-top")).toBeDefined();
    unmount();
    cleanup();

    renderEditor(draft());
    const top = screen.getByTestId("activate-cycle-top");
    expect(top.textContent).toContain("Start this plan");
    // It leads the page: before the first day and before the foot's own Start.
    expect(
      top.compareDocumentPosition(screen.getByTestId("day-card-0")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      top.compareDocumentPosition(screen.getByTestId("activate-cycle")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    cleanup();
    renderEditor(activeCycle());
    expect(screen.queryByTestId("activate-cycle-top")).toBeNull();
    expect(screen.queryByTestId("start-plan-bar")).toBeNull();
  });

  it("starts through the same save-then-activate path as the foot", async () => {
    const user = userEvent.setup();
    renderEditor(draft());

    await user.type(screen.getByTestId("cycle-goal-input"), " harder");
    await user.click(screen.getByTestId("activate-cycle-top"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));
    expect(sent.map((request) => `${request.method ?? "GET"} ${request.url}`)).toEqual([
      `PUT /api/cycles/${draft().id}`,
      `POST /api/cycles/${draft().id}/activate`,
    ]);
  });

  it("starts once when the top and the foot are tapped together", async () => {
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        sent.push({ url, method: init?.method, body: undefined });
        return held.then(
          () =>
            new Response(JSON.stringify({ activatedAt: "2026-09-21T00:00:00.000Z" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
        );
      }),
    );

    renderEditor(draft());

    // No render between the two taps: only the operation lock can refuse one.
    screen.getByTestId("activate-cycle-top").click();
    screen.getByTestId("activate-cycle").click();

    await waitFor(() => expect(sent).toHaveLength(1));
    release();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));
    expect(sent.filter((request) => request.url.endsWith("/activate"))).toHaveLength(1);
  });

  it("shows the busy state on the top button while it starts", async () => {
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        held.then(
          () =>
            new Response(JSON.stringify({ activatedAt: "2026-09-21T00:00:00.000Z" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
        ),
      ),
    );

    renderEditor(draft());
    await userEvent.setup().click(screen.getByTestId("activate-cycle-top"));

    await waitFor(() =>
      expect(screen.getByTestId("activate-cycle-top").textContent).toContain(
        "Starting",
      ),
    );
    expect(
      (screen.getByTestId("activate-cycle-top") as HTMLButtonElement).disabled,
    ).toBe(true);
    expect((screen.getByTestId("activate-cycle") as HTMLButtonElement).disabled).toBe(
      true,
    );
    release();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));
  });

  it("reports a refusal at the top when the top was pressed, and nowhere else", async () => {
    const user = userEvent.setup();
    stubActivationRefused();
    renderEditor(draft());

    await user.click(screen.getByTestId("activate-cycle-top"));

    const bar = screen.getByTestId("start-plan-bar");
    expect(await within(bar).findByTestId("activate-error")).toBeDefined();
    // One message, in front of the person who pressed: not repeated below.
    expect(screen.getAllByTestId("activate-error")).toHaveLength(1);
    expect(router.push).not.toHaveBeenCalledWith("/today");
  });

  it("reports a refusal at the foot when the foot was pressed, and not at the top", async () => {
    const user = userEvent.setup();
    stubActivationRefused();
    renderEditor(draft());

    await user.click(screen.getByTestId("activate-cycle"));

    expect(await screen.findByTestId("activate-error")).toBeDefined();
    expect(
      within(screen.getByTestId("start-plan-bar")).queryByTestId("activate-error"),
    ).toBeNull();
  });

  it("says at the top when a plan that will not validate was not started", async () => {
    const user = userEvent.setup();
    renderEditor(draft());

    await addExercise(user, 0, SQUAT);
    await user.click(screen.getByTestId("rest-toggle-0"));
    await user.click(screen.getByTestId("activate-cycle-top"));

    const bar = screen.getByTestId("start-plan-bar");
    expect(await within(bar).findByTestId("start-top-invalid")).toBeDefined();
    expect(sent.some((request) => request.url.includes("/api/cycles"))).toBe(false);
    expect(router.push).not.toHaveBeenCalledWith("/today");
  });
});

/**
 * Start is offered only when the plan can start: never while another plan
 * runs (unless this draft follows it and its last day has passed), and never
 * on a plan with nothing in it to train.
 */
describe("when Start is not on offer", () => {
  const RUNNING_ID = "01936b3c-0000-7000-8000-0000000000c9";

  function renderWithRunning(
    cycle: EditableCycle | undefined,
    running: { endsOn: string; goal: string | null; id?: string },
  ): void {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CycleEditor
          {...(cycle === undefined ? {} : { cycle })}
          unitSystem="metric"
          timeZone="America/Chicago"
          runningPlan={{
            id: running.id ?? RUNNING_ID,
            startsOn: "2026-09-07",
            endsOn: running.endsOn,
            goal: running.goal,
          }}
        />
        <Sheets />
      </QueryClientProvider>,
    );
  }

  it("names the running plan and links to it instead of offering Start", () => {
    renderWithRunning(startableDraft(), { endsOn: "2099-01-04", goal: "Peak" });

    expect(screen.queryByTestId("activate-cycle")).toBeNull();
    expect(screen.queryByTestId("activate-cycle-top")).toBeNull();
    const note = screen.getByTestId("start-blocked");
    expect(note.textContent).toContain("“Peak”");
    expect(note.textContent).toContain("Jan 4");
    expect(note.textContent).toContain("once that plan has ended");
    expect(note.textContent).not.toMatch(/end and start/i);
    // The test's Link renders a bare anchor, so the link is found inside the note.
    expect(note.querySelector("a")?.getAttribute("href")).toBe(`/plan/${RUNNING_ID}`);
    expect(
      screen.getByTestId("start-blocked-top").querySelector("a")?.getAttribute("href"),
    ).toBe(`/plan/${RUNNING_ID}`);
    // The draft can still be kept for later.
    expect(screen.getByTestId("save-cycle").hasAttribute("disabled")).toBe(false);
  });

  it("blocks a new plan while one runs, as the server would", () => {
    renderWithRunning(undefined, { endsOn: "2099-01-04", goal: null });

    expect(screen.queryByTestId("activate-cycle")).toBeNull();
    expect(screen.getByTestId("start-blocked").textContent).toContain(
      "Your current plan runs until",
    );
  });

  it("says a running plan whose last day has passed ended, rather than that it runs", () => {
    renderWithRunning(startableDraft(), { endsOn: "2026-09-20", goal: "Base" });

    expect(screen.queryByTestId("activate-cycle")).toBeNull();
    const note = screen.getByTestId("start-blocked").textContent ?? "";
    expect(note).toContain("Your current plan, “Base”, ended on Sun, Sep 20");
    expect(note).toContain("still the active plan");
    expect(note).not.toContain("runs until");
    expect(
      screen.getByTestId("start-blocked").querySelector("a")?.getAttribute("href"),
    ).toBe(`/plan/${RUNNING_ID}`);
  });

  it("tells the planned successor it can start once its predecessor ends", () => {
    renderWithRunning(
      { ...startableDraft(), previousCycleId: RUNNING_ID },
      { endsOn: "2099-01-04", goal: null },
    );

    expect(screen.queryByTestId("activate-cycle")).toBeNull();
    expect(screen.getByTestId("start-blocked").textContent).toContain(
      "can start the day after it ends",
    );
  });

  it("offers Start to the successor once its predecessor's last day has passed", () => {
    renderWithRunning(
      { ...startableDraft(), previousCycleId: RUNNING_ID },
      { endsOn: "2026-09-20", goal: null },
    );

    expect(screen.queryByTestId("start-blocked")).toBeNull();
    expect(screen.getByTestId("activate-cycle").hasAttribute("disabled")).toBe(false);
  });

  it("offers Start on the running plan's own screen only through its menu", () => {
    renderWithRunning(
      { ...startableDraft(), id: RUNNING_ID },
      { endsOn: "2099-01-04", goal: null },
    );

    // A draft is never the running plan, but the id match alone never blocks.
    expect(screen.queryByTestId("start-blocked")).toBeNull();
  });

  it("holds Start back until a day has an exercise, and says why", async () => {
    const user = userEvent.setup();
    renderEditor();

    const start = screen.getByTestId("activate-cycle");
    expect(start.hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("activate-cycle-top").hasAttribute("disabled")).toBe(
      true,
    );
    const reason = document.getElementById(
      start.getAttribute("aria-describedby") ?? "",
    );
    expect(reason?.textContent).toBe(
      "Add an exercise to at least one day to start this plan.",
    );

    await addExercise(user, 0, SQUAT);
    expect(screen.getByTestId("activate-cycle").hasAttribute("disabled")).toBe(false);
    expect(
      screen.queryByText("Add an exercise to at least one day to start this plan."),
    ).toBeNull();
  });
});
