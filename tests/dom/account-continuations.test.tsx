import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CycleEditor } from "@/features/cycles/cycle-editor";
import { PreferencesScreen } from "@/features/settings/preferences-screen";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import {
  ACCENT_STORAGE_KEY,
  APPEARANCE_OWNER_STORAGE_KEY,
  THEME_STORAGE_KEY,
} from "@/features/ui/theme";
import { CYCLE_DAY_COUNT } from "@/lib/cycles/plan-input";
import type { EditableCycle } from "@/server/repositories/cycle-editor";

import { bindFakeAccount, type FakeAccount } from "../fixtures/fake-account";

/**
 * Work that was started for one account and finishes after another took over.
 *
 * The screen that started it is normally gone by then — the account provider
 * remounts everything — but its request is not, and what it does when it lands
 * reaches past the screen: the page's colours and the device's mirror of them,
 * the router, the shared sheet stack. Each of these must be left to the account
 * now signed in. The screens stay mounted here on purpose, which is the harder
 * case: nothing but the account check stands between the late answer and the
 * shared UI.
 */

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/settings",
}));

vi.mock("@/features/offline/sync-engine-provider", () => ({
  resetSyncEngine: vi.fn(),
  useSyncEngine: () => ({ state: { pendingCount: 0 } }),
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const PREFERENCES = {
  unitSystem: "imperial",
  effortScale: "rir",
  restTimerDefaultSeconds: 120,
  wakeLockEnabled: true,
  equipmentSlugs: [],
  theme: "dark",
  accent: "lime",
  primaryGoal: "Get stronger",
  trainingExperience: "intermediate",
  timezone: "America/Chicago",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Requests held until the test lets them answer. */
let held: Array<{ url: string; method: string; release: () => void }>;
let account: FakeAccount;

function stubFetch(answer: (url: string, method: string, body: unknown) => Response) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      if (method === "GET") return Promise.resolve(answer(url, method, body));
      return new Promise<Response>((resolve) => {
        held.push({ url, method, release: () => resolve(answer(url, method, body)) });
      });
    }),
  );
}

function client(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

async function releaseAll(): Promise<void> {
  await act(async () => {
    for (const request of held.splice(0)) request.release();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function painted(): string {
  const root = document.documentElement;
  return `${root.dataset.theme ?? "unset"}/${root.dataset.accent ?? "unset"}`;
}

beforeEach(() => {
  held = [];
  resetUi();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.accent;
  router.push.mockClear();
  router.refresh.mockClear();
  router.replace.mockClear();
  account = bindFakeAccount("user-a");
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
});

afterEach(() => {
  account.unbind();
  vi.unstubAllGlobals();
});

describe("a continuation that lands after the account changed", () => {
  it("does not paint or mirror the departing account's saved appearance", async () => {
    const user = userEvent.setup();
    stubFetch((_url, method, body) =>
      method === "PUT"
        ? json({ preferences: body })
        : json({ preferences: PREFERENCES, equipment: [] }),
    );
    render(
      <QueryClientProvider client={client()}>
        <PreferencesScreen
          displayName="A"
          version="0.1.0"
          notice={null}
          signIn={{ hasPassword: true, passkeys: 0 }}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByTestId("pick-theme-light"));
    await user.click(screen.getByTestId("pick-accent-sky"));
    await user.click(screen.getByTestId("save-preferences"));
    await waitFor(() => expect(held).toHaveLength(1));

    // B takes over, and B's own colours go on.
    account.switchTo("user-b");
    document.documentElement.dataset.theme = "dark";
    document.documentElement.dataset.accent = "teal";

    await releaseAll();

    expect(painted()).toBe("dark/teal");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(ACCENT_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(APPEARANCE_OWNER_STORAGE_KEY)).toBeNull();

    // Leaving the screen does not put A's saved choice back either.
    cleanup();
    expect(painted()).toBe("dark/teal");
  });

  it("still mirrors a save that lands for the account that made it", async () => {
    const user = userEvent.setup();
    stubFetch((_url, method, body) =>
      method === "PUT"
        ? json({ preferences: body })
        : json({ preferences: PREFERENCES, equipment: [] }),
    );
    render(
      <QueryClientProvider client={client()}>
        <PreferencesScreen
          displayName="A"
          version="0.1.0"
          notice={null}
          signIn={{ hasPassword: true, passkeys: 0 }}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByTestId("pick-theme-light"));
    await user.click(screen.getByTestId("save-preferences"));
    await waitFor(() => expect(held).toHaveLength(1));
    await releaseAll();

    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
    expect(localStorage.getItem(APPEARANCE_OWNER_STORAGE_KEY)).toBe("user-a");
  });

  it("does not refresh the next account's page after a rename lands", async () => {
    const user = userEvent.setup();
    stubFetch((url, _method, body) =>
      url === "/api/settings/account"
        ? json({ user: { id: "user-a", ...(body as object), isAdmin: false } })
        : json({ preferences: PREFERENCES, equipment: [] }),
    );
    render(
      <QueryClientProvider client={client()}>
        <PreferencesScreen
          displayName="A"
          version="0.1.0"
          notice={null}
          signIn={{ hasPassword: true, passkeys: 0 }}
        />
        <Sheets />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByTestId("account-name"));
    await user.click(await screen.findByTestId("save-account-name"));
    await waitFor(() => expect(held).toHaveLength(1));

    account.switchTo("user-b");
    await releaseAll();

    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("does not navigate the next account after a start lands", async () => {
    const user = userEvent.setup();
    stubFetch(() => json({ activatedAt: "2026-09-23T18:00:00.000Z" }));
    render(
      <QueryClientProvider client={client()}>
        <CycleEditor cycle={draftCycle()} unitSystem="metric" />
        <Sheets />
      </QueryClientProvider>,
    );

    await user.click(screen.getByTestId("activate-cycle"));
    await waitFor(() => expect(held).toHaveLength(1));
    expect(held[0]?.url).toBe(`/api/cycles/${draftCycle().id}/activate`);

    account.switchTo("user-b");
    await releaseAll();

    expect(router.push).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("does not navigate the next account after a discard lands", async () => {
    const user = userEvent.setup();
    stubFetch(() => json({ cycleId: draftCycle().id }));
    render(
      <QueryClientProvider client={client()}>
        <CycleEditor cycle={draftCycle()} unitSystem="metric" />
        <Sheets />
      </QueryClientProvider>,
    );

    await user.click(screen.getByTestId("delete-cycle"));
    await user.click(await screen.findByTestId("delete-cycle-confirmed"));
    await waitFor(() => expect(held).toHaveLength(1));

    account.switchTo("user-b");
    await releaseAll();

    expect(router.push).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
  });
});

function draftCycle(): EditableCycle {
  return {
    id: "01936b3c-0000-7000-8000-0000000000fe",
    status: "draft",
    revision: 0,
    startsOn: "2026-09-28",
    endsOn: "2026-10-11",
    goal: "Base",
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
      // Something to train, so Start is on offer: an empty plan does not offer it.
      exercises:
        dayOffset === 0
          ? [
              {
                id: "01936b3c-0000-7000-8000-0000000000d1",
                exerciseId: "01936b3c-0000-7000-8000-0000000000a1",
                exerciseName: "Back Squat",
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
            ]
          : [],
    })),
  };
}
