import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GenerateFirstCycleButton } from "@/features/cycles/generate-first-cycle-button";

/**
 * The empty plan screen's primary action. Generation can take a while and can
 * fail, and both are the user's problem if the button hides them — so what is
 * pinned here is that it says it is working and says what went wrong.
 */

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/plan",
}));

function renderButton(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <GenerateFirstCycleButton />
    </QueryClientProvider>,
  );
}

function respond(body: unknown, status: number): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
      ),
    ),
  );
}

beforeEach(() => {
  router.push.mockClear();
  router.refresh.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GenerateFirstCycleButton", () => {
  it("asks the server and opens the cycle it made", async () => {
    respond({ cycleId: "01936b3c-0000-7000-8000-0000000000c1" }, 201);
    const user = userEvent.setup();
    renderButton();

    await user.click(screen.getByTestId("generate-cycle"));

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(
        "/plan/01936b3c-0000-7000-8000-0000000000c1",
      );
    });
    expect(router.refresh).toHaveBeenCalled();
  });

  it("shows the drafting bar while the plan is being written", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    const user = userEvent.setup();
    renderButton();

    expect(screen.queryByTestId("drafting-progress")).toBeNull();
    await user.click(screen.getByTestId("generate-cycle"));

    expect(await screen.findByTestId("drafting-progress")).not.toBeNull();
  });

  it("sends the request without asking to regenerate", async () => {
    const sent: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        sent.push({
          url,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        });
        return Promise.resolve(
          new Response(JSON.stringify({ cycleId: "c1" }), {
            status: 201,
            headers: { "content-type": "application/json" },
          }),
        );
      }),
    );
    const user = userEvent.setup();
    renderButton();

    await user.click(screen.getByTestId("generate-cycle"));

    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]).toEqual({
      url: "/api/cycles/generate",
      body: { regenerate: false, requestId: expect.any(String) },
    });
  });

  it("says what went wrong and stays on the page", async () => {
    respond({ error: { code: "conflict", message: "Finish onboarding first." } }, 409);
    const user = userEvent.setup();
    renderButton();

    await user.click(screen.getByTestId("generate-cycle"));

    expect(await screen.findByTestId("generate-error")).not.toBeNull();
    expect(screen.getByTestId("generate-error").textContent).toBe(
      "Finish onboarding first.",
    );
    expect(router.push).not.toHaveBeenCalled();
  });
});
