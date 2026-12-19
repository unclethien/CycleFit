import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetSyncEngine,
  SyncEngineProvider,
} from "@/features/offline/sync-engine-provider";
import { WorkoutCard } from "@/features/today/workout-card";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { getOfflineDb } from "@/lib/offline/db";
import { listAllOps } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";

import { accountWrapper, resetTestAccount } from "../fixtures/account-provider";

/**
 * Today's workout card.
 *
 * The card is the entry point to the one flow that has to survive no network,
 * so what matters here is less how it looks than what reaches disk before it
 * navigates — and that it renders from the cached snapshot at all.
 */

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/today",
}));

const EXERCISE_ID = "01936b3c-0000-7000-8000-0000000000e2";

/**
 * A fresh user — and therefore a fresh queue — per test.
 *
 * The offline database is named after the user, and Dexie's delete is
 * asynchronous: tearing down a shared name lets the deletion land inside the
 * next test and wipe a snapshot it had just written. Distinct names make the
 * isolation structural instead of a matter of timing.
 */
let userId: string;

function plannedExercise() {
  return {
    id: newOperationId(),
    exerciseId: EXERCISE_ID,
    position: 0,
    groupId: null,
    groupPosition: null,
    sets: 3,
    repMin: 5,
    repMax: 8,
    targetLoadKg: null,
    targetRir: null,
    targetRpe: null,
    targetDurationSeconds: null,
    targetDistanceM: null,
    targetAssistedLoadKg: null,
    restSeconds: 120,
    progressionStrategy: "linear",
    note: null,
    previousPerformance: null,
    prescription: null,
  };
}

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    activeSession: null,
    todayPlan: {
      cycleId: newOperationId(),
      cycleStartsOn: "2026-08-24",
      date: "2026-08-29",
      dayOffset: 5,
      workoutDayId: newOperationId(),
      completedToday: null,
      name: "Lower A",
      isRest: false,
      estimatedMinutes: 55,
      notes: null,
      groups: [],
      plannedExercises: [plannedExercise()],
    },
    exerciseNames: [{ id: EXERCISE_ID, name: "Back Squat", modality: "strength" }],
    preferences: {
      unitSystem: "imperial",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
    },
    ...overrides,
  };
}

/**
 * The snapshot answers; the operations endpoint does not.
 *
 * A stub that returned 200 for every URL would let the drain believe it had
 * delivered `start_session`, empty the queue, and make every assertion about
 * queued work depend on whether the drain happened to run first. Refusing the
 * ops endpoint is also the state these tests are about: a workout begun with no
 * network, still on the phone.
 */
function renderCard(body: unknown): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url.startsWith("/api/workouts/ops")) {
        return Promise.reject(new TypeError("Failed to fetch"));
      }

      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <SyncEngineProvider userId={userId}>
        <WorkoutCard />
        <Sheets />
      </SyncEngineProvider>
    </QueryClientProvider>,
    { wrapper: accountWrapper(userId) },
  );
}

beforeEach(() => {
  router.push.mockClear();
  userId = newOperationId();
});

afterEach(() => {
  // No delete: each test owns a differently-named database, so there is nothing
  // to clean up between them — and Dexie's delete is asynchronous enough that
  // tearing one down here landed inside the next test instead.
  resetTestAccount();
  resetUi();
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("today's workout card", () => {
  it("shows the planned workout with its exercises", async () => {
    renderCard(snapshot());

    expect(await screen.findByTestId("today-workout")).toBeDefined();
    // Under no page title that names the day (the logger's Start tab), the
    // card keeps its own heading.
    expect(screen.getByRole("heading", { level: 2, name: /Lower A/ })).toBeDefined();
    expect(screen.getByText("Back Squat")).toBeDefined();
    // The range with an en dash, as Plan, the briefing and the logger write it.
    expect(screen.getByText("3 × 5–8")).toBeDefined();
  });

  it("writes the session to the queue before it navigates", async () => {
    renderCard(snapshot());

    await userEvent.click(await screen.findByTestId("start-workout"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));

    /**
     * The order is the point, not the fact of the write. OFFLINE_SYNC.md §4
     * requires the mutation to be durable before the UI moves on — a navigation
     * that happened first would leave a workout that exists only in the router's
     * history if the tab died in between.
     */
    const queued = await listAllOps(getOfflineDb(userId));
    expect(queued).toHaveLength(1);
    expect(queued[0]?.kind).toBe("start_session");
  });

  it("leaves the cached snapshot alone when a workout starts", async () => {
    renderCard(snapshot());

    await userEvent.click(await screen.findByTestId("start-workout"));
    await waitFor(() => expect(router.push).toHaveBeenCalled());

    /**
     * OFFLINE_SYNC.md §2: the snapshot is server truth and is never merged with
     * pending operations. Writing the new session here instead would be lost —
     * a refresh landing before the queue drains reads `activeSession: null`
     * from a server that has not seen `start_session` yet, and overwrites the
     * workout in progress. `resolveActiveSession` reads the queue alongside.
     */
    const cached = await getOfflineDb(userId).snapshot.get("activeSession");

    expect(cached?.value).toBeNull();
  });

  it("shows the queued workout as in progress before it has drained", async () => {
    renderCard(snapshot());

    await userEvent.click(await screen.findByTestId("start-workout"));

    // The whole point of the queue read: offline, this session exists nowhere
    // else, and the card must still offer to resume it rather than to start
    // a second one.
    expect(await screen.findByTestId("resume-workout")).toBeDefined();
    expect(screen.queryByTestId("start-workout")).toBeNull();
  });

  it("offers to resume rather than restart when a session is already open", async () => {
    renderCard(
      snapshot({
        activeSession: {
          id: newOperationId(),
          cycleId: null,
          workoutDayId: null,
          startedAt: "2026-08-29T15:00:00.000Z",
          timezone: "America/Chicago",
          energy: null,
          soreness: null,
          notes: null,
          exerciseLogs: [],
        },
      }),
    );

    expect(await screen.findByTestId("resume-workout")).toBeDefined();
    expect(screen.queryByTestId("start-workout")).toBeNull();
  });

  it("offers a shorter version below Start without changing what Start does", async () => {
    renderCard(snapshot());

    const start = await screen.findByTestId("start-workout");
    const shorter = screen.getByTestId("workout-duration-open");

    // Below Start, which is what says the full workout is still the offer.
    expect(
      start.compareDocumentPosition(shorter) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await userEvent.click(start);
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));

    /**
     * An ordinary start is still an ordinary start. The whole day is accepted
     * and the frozen context stays at version 1 — a Start that had quietly
     * become a shorter-workout start would log less than the plan asked for
     * and record no reason for it.
     */
    const [queued] = await listAllOps(getOfflineDb(userId));
    const payload = queued?.payload as {
      startContext: {
        version: number;
        acceptedSlotIds: string[];
        baseSlots: unknown[];
      };
    };
    expect(payload.startContext.version).toBe(1);
    expect(payload.startContext.acceptedSlotIds).toHaveLength(
      payload.startContext.baseSlots.length,
    );
  });

  it("asks for one online refresh when the cached plan carries no proof", async () => {
    renderCard(snapshot());

    await userEvent.click(await screen.findByTestId("workout-duration-open"));

    expect(screen.getByTestId("workout-duration-unavailable")).toBeDefined();
    expect(screen.queryByTestId("workout-duration-preview")).toBeNull();
  });

  it("says a rest day is a rest day rather than offering a workout", async () => {
    renderCard(
      snapshot({
        todayPlan: { ...snapshot().todayPlan, isRest: true, plannedExercises: [] },
      }),
    );

    const rest = await screen.findByTestId("today-workout-rest");
    expect(screen.queryByTestId("start-workout")).toBeNull();
    // The day's place in the cycle is the graph's to say, once, not the box's.
    expect(rest.textContent).not.toMatch(/Day \d+ of \d+/);
    // Nothing to shorten either: a rest day is not a short workout.
    expect(screen.queryByTestId("workout-duration")).toBeNull();
  });

  it("shows target load in the user's unit when the plan sets one", async () => {
    renderCard(
      snapshot({
        todayPlan: {
          ...snapshot().todayPlan,
          plannedExercises: [
            {
              ...plannedExercise(),
              targetLoadKg: "82.5",
            },
          ],
        },
      }),
    );

    expect(await screen.findByTestId("today-exercise-list")).toBeDefined();
    // Imperial unit from snapshot preferences, so 82.5 kg ≈ 181.9 lb
    expect(screen.getByText(/181\.9 lb/)).toBeDefined();
  });

  it("says a tempo every working set shares, past a warm-up with none", async () => {
    renderCard(
      snapshot({
        todayPlan: {
          ...snapshot().todayPlan,
          plannedExercises: [
            {
              ...plannedExercise(),
              sets: 4,
              plannedSets: {
                version: 1,
                items: [
                  {
                    setNumber: 1,
                    role: "warmup",
                    reps: 10,
                    durationSeconds: null,
                    tempo: null,
                  },
                  ...[2, 3, 4].map((setNumber) => ({
                    setNumber,
                    role: "working",
                    reps: 6,
                    durationSeconds: null,
                    tempo: "3010",
                  })),
                ],
              },
            },
          ],
        },
      }),
    );

    const list = await screen.findByTestId("today-exercise-list");
    expect(list.textContent).toContain("Tempo 3010");
    expect(
      [...list.querySelectorAll('[role="img"]')].some((node) =>
        node.getAttribute("aria-label")?.includes("at tempo 3 0 1 0"),
      ),
    ).toBe(true);
  });

  it("keeps the sets and reps of an exercise planned as warm-ups only, with their tempo", async () => {
    renderCard(
      snapshot({
        todayPlan: {
          ...snapshot().todayPlan,
          plannedExercises: [
            {
              ...plannedExercise(),
              sets: 2,
              repMin: 8,
              repMax: 8,
              plannedSets: {
                version: 1,
                items: [1, 2].map((setNumber) => ({
                  setNumber,
                  role: "warmup",
                  reps: 8,
                  durationSeconds: null,
                  tempo: "3010",
                })),
              },
            },
          ],
        },
      }),
    );

    const list = await screen.findByTestId("today-exercise-list");
    expect(list.textContent).toContain("2 × 8 · Tempo 3010");
  });

  it("says no tempo when the working sets differ in it", async () => {
    renderCard(
      snapshot({
        todayPlan: {
          ...snapshot().todayPlan,
          plannedExercises: [
            {
              ...plannedExercise(),
              plannedSets: {
                version: 1,
                items: [1, 2, 3].map((setNumber) => ({
                  setNumber,
                  role: "working",
                  reps: 6,
                  durationSeconds: null,
                  tempo: setNumber === 1 ? "3010" : "2010",
                })),
              },
            },
          ],
        },
      }),
    );

    const list = await screen.findByTestId("today-exercise-list");
    expect(list.textContent).not.toMatch(/Tempo/);
  });

  it("formats duration-based exercises as reps (time) not reps (count)", async () => {
    renderCard(
      snapshot({
        todayPlan: {
          ...snapshot().todayPlan,
          plannedExercises: [
            {
              ...plannedExercise(),
              repMin: null,
              repMax: null,
              targetDurationSeconds: 45,
            },
          ],
        },
      }),
    );

    expect(await screen.findByTestId("today-exercise-list")).toBeDefined();
    expect(screen.getByText("3 × 45 s")).toBeDefined();
  });

  it("uses singular 'exercise' and 'set' in the metadata when applicable", async () => {
    renderCard(
      snapshot({
        todayPlan: {
          ...snapshot().todayPlan,
          plannedExercises: [
            {
              ...plannedExercise(),
              sets: 1,
            },
          ],
        },
      }),
    );

    // Metadata should show "1 exercise · 1 set"
    const card = await screen.findByTestId("today-workout");
    expect(card.textContent).toContain("1 exercise");
    expect(card.textContent).toContain("1 set");
  });

  it("prevents duplicate start calls by guarding on the starting flag", async () => {
    renderCard(snapshot());

    const button = await screen.findByTestId("start-workout");
    // Simulate rapid clicks while starting is true (which disables the button)
    // The guard clause should return early if start() is called while starting
    // is already true, preventing duplicate starts.
    expect(button.hasAttribute("disabled")).toBe(false);
    await userEvent.click(button);
    // After click, button is disabled
    expect(button.hasAttribute("disabled")).toBe(true);
    // Verify only one operation was queued
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith("/workout");
    });
    const queued = await listAllOps(getOfflineDb(userId));
    expect(queued).toHaveLength(1);
  });

  it("shows singular 'exercise' with plural 'sets' when there are multiple sets", async () => {
    renderCard(
      snapshot({
        todayPlan: {
          ...snapshot().todayPlan,
          plannedExercises: [
            {
              ...plannedExercise(),
              sets: 5,
            },
          ],
        },
      }),
    );

    const card = await screen.findByTestId("today-workout");
    expect(card.textContent).toContain("1 exercise");
    expect(card.textContent).toContain("5 sets");
  });

  it("shows plural 'exercises' when there are multiple exercises", async () => {
    const secondEx = plannedExercise();
    secondEx.id = newOperationId();
    secondEx.position = 1;
    renderCard(
      snapshot({
        todayPlan: {
          ...snapshot().todayPlan,
          plannedExercises: [plannedExercise(), secondEx],
        },
      }),
    );

    const card = await screen.findByTestId("today-workout");
    expect(card.textContent).toContain("2 exercises");
  });

  describe("the exercise preview", () => {
    const GIF = "exercises/back-squat.gif";

    function withCatalogRow(row: Record<string, unknown>, planned = {}) {
      return snapshot({
        todayPlan: {
          ...snapshot().todayPlan,
          plannedExercises: [{ ...plannedExercise(), targetLoadKg: "100", ...planned }],
        },
        exerciseNames: [
          { id: EXERCISE_ID, name: "Back Squat", modality: "strength", ...row },
        ],
      });
    }

    async function openPreview(): Promise<HTMLElement> {
      const list = await screen.findByTestId("today-exercise-list");
      await userEvent.click(within(list).getByRole("button", { name: /Back Squat/ }));
      return screen.findByTestId("exercise-preview");
    }

    it("opens an exercise from its row before any workout starts", async () => {
      renderCard(
        withCatalogRow(
          { slug: "back-squat", mediaGifPath: GIF, mediaImagePath: null },
          {
            previousPerformance: {
              exerciseId: EXERCISE_ID,
              sessionId: newOperationId(),
              performedAt: "2026-08-22T15:00:00.000Z",
              sets: [1, 2, 3].map((setNumber) => ({
                setNumber,
                side: "both",
                isWarmup: false,
                loadKg: "95",
                addedLoadKg: null,
                assistedLoadKg: null,
                bodyweightKg: null,
                reps: 6,
                durationSeconds: null,
                distanceM: null,
                speedKmh: null,
                inclinePct: null,
                rir: null,
                rpe: null,
                effortScale: null,
                entryUnit: null,
              })),
            },
          },
        ),
      );

      const sheet = await openPreview();

      expect(within(sheet).getByRole("heading", { name: "Back Squat" })).toBeDefined();
      // The same line the row shows, so the two cannot disagree.
      const rowLine = screen
        .getByTestId("today-exercise-list")
        .querySelector(".nx-daylist-what")?.textContent;
      expect(rowLine).toMatch(/^3 × 5–8 · .+ lb$/);
      expect(within(sheet).getByTestId("exercise-preview-target").textContent).toBe(
        rowLine,
      );
      // And says it in the words the row does, not its symbols.
      const rowSpoken = screen
        .getByTestId("today-exercise-list")
        .querySelector(".nx-daylist-what")
        ?.getAttribute("aria-label");
      expect(rowSpoken).toMatch(/^3 sets of 5 to 8 at .+ pounds$/);
      expect(
        within(sheet)
          .getByTestId("exercise-preview-target")
          .querySelector('[role="img"]')
          ?.getAttribute("aria-label"),
      ).toBe(rowSpoken);
      expect(within(sheet).getByTestId("exercise-preview-media")).toBeDefined();
      expect(
        within(sheet).getByTestId("exercise-preview-previous").textContent,
      ).toMatch(/^Last time: /);
      // Previewing is not starting: nothing may reach the queue.
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(0);
      expect(router.push).not.toHaveBeenCalled();
    });

    it("puts the exercise's own videos first, then a search, all in new tabs", async () => {
      renderCard(
        withCatalogRow({
          slug: "back-squat",
          demoVideos: [
            { url: "https://youtu.be/in-depth-id", position: 2 },
            { url: "https://youtu.be/demo-id?si=abc", position: 1 },
          ],
        }),
      );

      const sheet = await openPreview();
      const buttons = within(within(sheet).getByTestId("exercise-preview-youtube"))
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]);

      // Catalog order, the short demo before the long one, and the search last.
      expect(buttons.map(([label]) => label)).toEqual([
        "Watch demo",
        "Watch in-depth",
        "Search YouTube",
      ]);
      expect(buttons[0]?.[1]).toBe("https://youtu.be/demo-id?si=abc");
      expect(buttons[1]?.[1]).toBe("https://youtu.be/in-depth-id");

      const youtube = within(sheet).getByTestId("exercise-preview-youtube-search");
      const search = new URL(youtube.getAttribute("href") ?? "");

      expect(search.hostname).toBe("www.youtube.com");
      expect(search.searchParams.get("search_query")).toBe("Back Squat exercise");
      expect(youtube.getAttribute("target")).toBe("_blank");
      expect(youtube.getAttribute("rel")).toContain("noopener");
      expect(
        within(sheet).getByTestId("exercise-preview-library").getAttribute("href"),
      ).toBe("/library/back-squat");
    });

    it("shows the catalogue's steps under the animation, one per line, as plain text", async () => {
      const steps =
        "1. Brace and sit down between your heels.\n2. <b>Drive</b> back up.";
      renderCard(
        withCatalogRow({
          slug: "back-squat",
          mediaGifPath: GIF,
          mediaImagePath: null,
          details: {
            description: null,
            instructions: `  ${steps}\n`,
            primaryMuscles: [],
            secondaryMuscles: [],
            equipment: [],
          },
        }),
      );

      const sheet = await openPreview();
      const shown = within(sheet).getByTestId("exercise-preview-instructions");

      expect(shown.textContent).toBe(steps);
      // Third-party text: the tag is shown as typed, never drawn as markup.
      expect(shown.querySelector("b")).toBeNull();
      expect(shown.className).toContain("whitespace-pre-line");
      expect(
        within(sheet)
          .getByTestId("exercise-preview-media")
          .compareDocumentPosition(shown) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("shows no steps for an exercise without them, or a copy saved before they were carried", async () => {
      renderCard(
        withCatalogRow({
          slug: "back-squat",
          details: {
            description: "Sit back and down, chest up.",
            instructions: "   ",
            primaryMuscles: [],
            secondaryMuscles: [],
            equipment: [],
          },
        }),
      );
      expect(
        within(await openPreview()).queryByTestId("exercise-preview-instructions"),
      ).toBeNull();
    });

    describe("the exercise's details with no connection", () => {
      const DETAILS = {
        description: "Sit back and down, chest up.",
        primaryMuscles: ["Quadriceps", "Gluteus Maximus"],
        secondaryMuscles: ["Adductor Magnus"],
        equipment: ["Barbell", "Squat Rack"],
      };

      /** The phone has no signal, so the sync engine says the server is out of reach. */
      function offline(): () => void {
        const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
        return () => online.mockRestore();
      }

      it("open in a sheet from the saved copy instead of following the library link", async () => {
        const restore = offline();
        try {
          renderCard(withCatalogRow({ slug: "back-squat", details: DETAILS }));
          const sheet = await openPreview();

          const open = await within(sheet).findByTestId("exercise-preview-details");
          expect(open.tagName).toBe("BUTTON");
          expect(within(sheet).queryByTestId("exercise-preview-library")).toBeNull();
          await userEvent.click(open);

          const details = await screen.findByTestId("exercise-details-sheet");
          expect(
            within(details).getByRole("heading", { name: "Back Squat" }),
          ).toBeDefined();
          expect(details.textContent).toContain("Sit back and down, chest up.");
          expect(details.textContent).toContain("Quadriceps, Gluteus Maximus");
          expect(details.textContent).toContain("Adductor Magnus");
          expect(details.textContent).toContain("Barbell, Squat Rack");
          // Reading the details is not starting: nothing reaches the queue.
          expect(await listAllOps(getOfflineDb(userId))).toHaveLength(0);
        } finally {
          restore();
        }
      });

      it("switch to the saved copy when the phone goes offline with the preview open", async () => {
        renderCard(withCatalogRow({ slug: "back-squat", details: DETAILS }));
        vi.mocked(fetch).mockImplementation((input) =>
          Promise.resolve(
            new Response(
              JSON.stringify(
                String(input).startsWith("/api/workouts/ops")
                  ? { results: [] }
                  : withCatalogRow({ slug: "back-squat", details: DETAILS }),
              ),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          ),
        );
        const sheet = await openPreview();
        expect(
          await within(sheet).findByTestId("exercise-preview-library"),
        ).toBeDefined();

        const restore = offline();
        try {
          window.dispatchEvent(new Event("offline"));
          await userEvent.click(
            await within(sheet).findByTestId("exercise-preview-details"),
          );
          expect(await screen.findByTestId("exercise-details-sheet")).toBeDefined();
        } finally {
          restore();
          // React Query heard the same event and pauses every query until it
          // hears the way back.
          window.dispatchEvent(new Event("online"));
        }
      });

      it("leave the library link as it was while the server answers", async () => {
        renderCard(withCatalogRow({ slug: "back-squat", details: DETAILS }));
        vi.mocked(fetch).mockImplementation((input) =>
          Promise.resolve(
            new Response(
              JSON.stringify(
                String(input).startsWith("/api/workouts/ops")
                  ? { results: [] }
                  : withCatalogRow({ slug: "back-squat", details: DETAILS }),
              ),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          ),
        );
        const sheet = await openPreview();

        expect(
          within(sheet).getByTestId("exercise-preview-library").getAttribute("href"),
        ).toBe("/library/back-squat");
        expect(within(sheet).queryByTestId("exercise-preview-details")).toBeNull();
      });

      it("offer no sheet when the saved copy predates details, and mark the link instead", async () => {
        const restore = offline();
        try {
          renderCard(withCatalogRow({ slug: "back-squat" }));
          const sheet = await openPreview();

          const link = within(sheet).getByTestId("exercise-preview-library");
          await waitFor(() => expect(link.textContent).toContain("Needs connection"));
          expect(within(sheet).queryByTestId("exercise-preview-details")).toBeNull();
        } finally {
          restore();
        }
      });
    });

    it("leaves out the library link when a cached snapshot carries no slug", async () => {
      // An earlier build's snapshot: no slug, no media, no history.
      renderCard(snapshot());

      const sheet = await openPreview();

      // No demo videos cached either, and the search is still there.
      expect(
        within(sheet).getByTestId("exercise-preview-youtube-search"),
      ).toBeDefined();
      expect(
        within(sheet).queryByTestId(/^exercise-preview-youtube-video-/),
      ).toBeNull();
      expect(within(sheet).queryByTestId("exercise-preview-library")).toBeNull();
      expect(within(sheet).queryByTestId("exercise-preview-media")).toBeNull();
      expect(within(sheet).queryByTestId("exercise-preview-previous")).toBeNull();
    });

    it("never draws a demo link that is not an https YouTube address", async () => {
      renderCard(
        withCatalogRow({
          demoVideos: [{ url: "javascript:alert(1)", position: 1 }],
        }),
      );

      const sheet = await openPreview();

      expect(
        within(sheet).queryByTestId("exercise-preview-youtube-video-1"),
      ).toBeNull();
      expect(
        within(sheet).getByTestId("exercise-preview-youtube-search"),
      ).toBeDefined();
    });

    it("closes on Done and leaves Start where it was", async () => {
      renderCard(snapshot());

      const sheet = await openPreview();
      await userEvent.click(within(sheet).getByRole("button", { name: "Done" }));

      await waitFor(() => expect(screen.queryByTestId("exercise-preview")).toBeNull());
      expect(screen.getByTestId("start-workout")).toBeDefined();
    });
  });

  describe("the exercise list", () => {
    const NAMES = ["Back Squat", "Bench Press", "Row", "Overhead Press", "Curl"];

    /** Exercises at the given positions, each its own library entry. */
    function exercisesAt(positions: number[]) {
      return positions.map((position) => ({
        ...plannedExercise(),
        exerciseId: `01936b3c-0000-7000-8000-00000000010${String(position)}`,
        position,
      }));
    }

    function listed(): string[] {
      return [...screen.getByTestId("today-exercise-list").querySelectorAll("li")].map(
        (row) => row.querySelector(".nx-daylist-name")?.textContent ?? "",
      );
    }

    function withExercises(positions: number[]) {
      return snapshot({
        todayPlan: {
          ...snapshot().todayPlan,
          plannedExercises: exercisesAt(positions),
        },
        exerciseNames: NAMES.map((name, position) => ({
          id: `01936b3c-0000-7000-8000-00000000010${String(position)}`,
          name,
          modality: "strength",
        })),
      });
    }

    it("follows the plan's positions, not the order the array arrived in", async () => {
      renderCard(withExercises([2, 0, 1]));

      await screen.findByTestId("today-exercise-list");
      expect(listed()).toEqual(["Back Squat", "Bench Press", "Row"]);
    });

    it("folds a long day to three rows and opens the rest on request", async () => {
      renderCard(withExercises([4, 3, 2, 1, 0]));

      await screen.findByTestId("today-exercise-list");
      expect(listed()).toEqual(["Back Squat", "Bench Press", "Row", "2 more"]);
      const more = screen.getByRole("button", { name: /2 more/ });
      expect(more.textContent).toContain("6 sets");

      await userEvent.click(more);
      expect(listed()).toEqual(NAMES);
      expect(screen.queryByRole("button", { name: /more/ })).toBeNull();
      // The button is gone, so focus carries on from the first row it revealed.
      expect(document.activeElement?.tagName).toBe("BUTTON");
      expect(document.activeElement?.textContent).toContain(NAMES[3]);
    });

    it("does not fold a day that is one row over, since the fold would hide one", async () => {
      renderCard(withExercises([0, 1, 2, 3]));

      await screen.findByTestId("today-exercise-list");
      expect(listed()).toEqual(NAMES.slice(0, 4));
    });
  });
});
