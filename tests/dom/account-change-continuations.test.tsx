import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GenerateFirstCycleButton } from "@/features/cycles/generate-first-cycle-button";
import { ResetPlanControl } from "@/features/cycles/reset-plan-control";
import { PasswordSheet } from "@/features/settings/password-sheet";
import { RestTodayControl } from "@/features/today/rest-today-control";
import { toast } from "@/features/ui/sheet-store";
import type { SnapshotTodayPlanPayload } from "@/lib/workouts/snapshot";

import { bindFakeAccount, type FakeAccount } from "../fixtures/fake-account";

/**
 * A screen that started work for one account and hears back after another has
 * signed in, in this tab or another. Whatever it was waiting for belongs to the
 * account that left, so the answer must not surface as a toast, an error, a
 * navigation or a follow-up request made for whoever is signed in now.
 */

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/plan",
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/features/ui/sheet-store", () => ({ toast: vi.fn(), openSheet: vi.fn() }));

const sync = vi.hoisted(() => ({
  db: null,
  queueOwnerId: "owner-a" as string | null,
  state: {
    initialized: true,
    status: "saved",
    pendingCount: 0,
    reauthRequired: false,
    reachable: true,
  },
  /** Runs inside the queue re-check, before it answers. */
  duringRefresh: null as (() => void) | null,
  engine: {
    subscribe: vi.fn(() => () => {}),
    refreshState: vi.fn(async () => {
      sync.duringRefresh?.();
      return sync.state;
    }),
    triggerDrain: vi.fn(async () => {}),
    getState: () => sync.state,
  },
}));
vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => sync,
}));

const CYCLE_ID = "01936b3c-0000-7000-8000-0000000000c1";
const REPLACEMENT_ID = "01936b3c-0000-7000-8000-0000000000c3";
const HASH = "a".repeat(64);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type Held = { url: string; release: () => void };
type Route = (body: Record<string, unknown>) => Response;

/**
 * Answers every request from `routes`, by path suffix; a path in `hold` waits
 * until the test releases it, which is when the account is changed under it.
 */
function stubNetwork(routes: Record<string, Route>, hold: string[] = []) {
  const sent: string[] = [];
  const held: Held[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      sent.push(url);
      const body = (
        typeof init?.body === "string" ? JSON.parse(init.body) : {}
      ) as Record<string, unknown>;
      const suffix = Object.keys(routes)
        .sort((a, b) => b.length - a.length)
        .find((key) => url.endsWith(key));
      if (suffix === undefined) return Promise.reject(new Error(`unexpected ${url}`));
      const answer = routes[suffix]!;
      if (!hold.includes(suffix)) return Promise.resolve(answer(body));
      return new Promise<Response>((resolve) => {
        held.push({ url, release: () => resolve(answer(body)) });
      });
    }),
  );
  return { sent, held };
}

function renderWithClient(ui: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

/** Lets every settled promise run its continuations. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

let account: FakeAccount;

beforeEach(() => {
  account = bindFakeAccount("owner-a");
  sync.duringRefresh = null;
  router.refresh.mockClear();
  router.push.mockClear();
  vi.mocked(toast).mockClear();
});

afterEach(() => {
  account.unbind();
  vi.unstubAllGlobals();
});

function todayPlan(): SnapshotTodayPlanPayload {
  return {
    cycleId: CYCLE_ID,
    planRevision: 3,
    cycleStartsOn: "2026-09-07",
    date: "2026-09-07",
    dayOffset: 0,
    workoutDayId: "01936b3c-0000-7000-8000-0000000000d0",
    name: "Upper",
    isRest: false,
    estimatedMinutes: null,
    notes: null,
    groups: [],
    plannedExercises: [],
    progress: { sessionsDone: 0, streakWeeks: 0 },
  };
}

const SKIP_PREVIEW = {
  cycleId: CYCLE_ID,
  expectedRevision: 3,
  contextHash: HASH,
  today: "2026-09-07",
  previewOnly: true,
  kind: "skip",
  restDayId: "01936b3c-0000-7000-8000-0000000000d2",
  moves: [],
  unavailableDates: [],
  consecutiveWorkouts: [],
  requiresAvailabilityConfirmation: false,
};

const restRoutes = {
  "/changes/preview": () => json({ preview: SKIP_PREVIEW }),
  "/changes": (body: Record<string, unknown>) =>
    json({
      replayed: false,
      request: { requestId: body.requestId, kind: "skip", status: "pending" },
    }),
  "/changes/apply": () =>
    json({
      replayed: false,
      result: {
        kind: "skip",
        cycleId: CYCLE_ID,
        appliedAt: "2026-09-07T15:00:00.000Z",
        revision: 4,
        today: "2026-09-07",
        moves: [],
        unavailableDates: [],
      },
    }),
};

describe("taking a rest day when the account changes", () => {
  it("sends nothing more once the account changed during the queue re-check", async () => {
    const network = stubNetwork(restRoutes);
    const user = userEvent.setup();
    renderWithClient(<RestTodayControl plan={todayPlan()} />);

    await user.click(screen.getByTestId("rest-today-preview"));
    await screen.findByTestId("rest-today-confirm");
    sync.duringRefresh = () => account.switchTo("owner-b");
    await user.click(screen.getByTestId("rest-today-confirm"));
    await settle();

    // The preview went out for A; neither the record nor the approval went out
    // for B.
    expect(network.sent).toEqual([`/api/cycles/${CYCLE_ID}/changes/preview`]);
    expect(toast).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(screen.queryByTestId("rest-today-error")).toBeNull();
  });

  it("says nothing about an approval that lands after the account changed", async () => {
    const network = stubNetwork(restRoutes, ["/changes/apply"]);
    const user = userEvent.setup();
    renderWithClient(<RestTodayControl plan={todayPlan()} />);

    await user.click(screen.getByTestId("rest-today-preview"));
    await user.click(await screen.findByTestId("rest-today-confirm"));
    await waitFor(() => expect(network.held).toHaveLength(1));

    account.switchTo("owner-b");
    network.held[0]!.release();
    await settle();

    expect(toast).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(screen.queryByTestId("rest-today-done")).toBeNull();
    expect(screen.queryByTestId("rest-today-error")).toBeNull();
  });
});

describe("resetting a plan when the account changes", () => {
  it("neither announces nor opens the replacement once the account changed", async () => {
    const network = stubNetwork(
      {
        "/changes/preview": () =>
          json({
            preview: {
              cycleId: CYCLE_ID,
              expectedRevision: 1,
              contextHash: HASH,
              today: "2026-09-07",
              previewOnly: true,
              kind: "reset",
              currentStartsOn: "2026-09-07",
              currentEndsOn: "2026-09-20",
              startsOn: "2026-09-07",
              loggedWorkouts: 0,
              keepsCurrentPlan: true,
              requiresReplacementApproval: true,
            },
          }),
        "/changes": (body) =>
          json({
            replayed: false,
            request: { requestId: body.requestId, kind: "reset", status: "pending" },
          }),
        "/changes/replacement": () =>
          json({
            replacement: {
              ok: true,
              cycleId: REPLACEMENT_ID,
              existing: false,
              source: "deterministic",
            },
          }),
        "/changes/apply": () =>
          json({
            replayed: false,
            result: {
              kind: "reset",
              archivedCycleId: CYCLE_ID,
              replacementCycleId: REPLACEMENT_ID,
              appliedAt: "2026-09-07T15:00:00.000Z",
            },
          }),
      },
      ["/changes/apply"],
    );
    const user = userEvent.setup();
    renderWithClient(<ResetPlanControl cycleId={CYCLE_ID} revision={1} />);

    await user.click(screen.getByTestId("reset-plan-begin"));
    await user.click(await screen.findByTestId("reset-plan-draft"));
    await user.click(await screen.findByTestId("reset-plan-approve-button"));
    await waitFor(() => expect(network.held).toHaveLength(1));

    account.switchTo("owner-b");
    network.held[0]!.release();
    await settle();

    expect(toast).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(screen.queryByTestId("reset-plan-error")).toBeNull();
  });
});

describe("generating a first cycle when the account changes", () => {
  it("does not open A's new cycle under B, nor report it as a failure", async () => {
    const network = stubNetwork(
      { "/api/cycles/generate": () => json({ cycleId: CYCLE_ID }, 201) },
      ["/api/cycles/generate"],
    );
    const user = userEvent.setup();
    renderWithClient(<GenerateFirstCycleButton />);

    await user.click(screen.getByTestId("generate-cycle"));
    await waitFor(() => expect(network.held).toHaveLength(1));

    account.switchTo("owner-b");
    network.held[0]!.release();
    await settle();

    expect(router.push).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(screen.queryByTestId("generate-error")).toBeNull();
  });
});

describe("changing a password when the account changes", () => {
  it("neither toasts, refreshes, closes nor reports an error", async () => {
    const network = stubNetwork(
      { "/api/settings/password": () => json({ ok: true, sessionsRevoked: 2 }) },
      ["/api/settings/password"],
    );
    const close = vi.fn();
    const user = userEvent.setup();
    renderWithClient(<PasswordSheet hasPassword={false} close={close} />);

    await user.type(screen.getByLabelText(/new password/i), "a-long-new-password-1");
    await user.click(screen.getByTestId("save-password"));
    await waitFor(() => expect(network.held).toHaveLength(1));

    account.switchTo("owner-b");
    network.held[0]!.release();
    await settle();

    expect(toast).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
