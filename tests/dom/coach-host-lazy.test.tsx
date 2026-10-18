import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CoachHost } from "@/features/coach/coach-host";
import { resetCoachPanel } from "@/features/coach/coach-panel-store";
import { resetTestAccount, TestAccountProvider } from "../fixtures/account-provider";

/**
 * The coach conversation is a chunk of its own.
 *
 * The host sits in the layout, so a static import shipped the whole
 * conversation with every screen's first load, the logger's included. Pinned
 * here: nothing of it is fetched while the bubble is only on screen, it arrives
 * with the first open.
 */

const loads = vi.hoisted(() => ({ count: 0 }));

// A factory runs when the module is first imported, so the count is how many
// times the chunk was asked for.
vi.mock("@/features/coach/coach-conversation", () => {
  loads.count += 1;
  return {
    CoachConversation: () => <div data-testid="conversation-stub" />,
  };
});

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/today",
}));

const USER = "01936b3c-0000-7000-8000-00000000d001";

beforeEach(() => {
  loads.count = 0;
  resetCoachPanel();
  document.cookie = `cyclefit_user=${USER}`;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url.startsWith("/api/onboarding/status")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              onboarded: true,
              unitSystem: "metric",
              coachName: "Kai",
              aiEnabled: true,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      throw new Error(`unexpected ${url}`);
    }),
  );
});

afterEach(() => {
  resetTestAccount();
  document.cookie = "cyclefit_user=; max-age=0";
  vi.unstubAllGlobals();
});

describe("CoachHost loading", () => {
  it("fetches the conversation on the first open and not before", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <CoachHost />
      </QueryClientProvider>,
      { wrapper: TestAccountProvider },
    );

    const bubble = await screen.findByTestId("coach-bubble");
    // The bubble is up and the coach is offered, with none of the conversation
    // asked for.
    expect(loads.count).toBe(0);
    expect(screen.queryByTestId("conversation-stub")).toBeNull();

    await userEvent.setup().click(bubble);

    expect(await screen.findByTestId("conversation-stub")).toBeTruthy();
    expect(loads.count).toBe(1);
  });
});
