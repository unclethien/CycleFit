import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { PasswordSheet } from "@/features/settings/password-sheet";
import { getUiState, resetUi } from "@/features/ui/sheet-store";
import { HttpError } from "@/lib/query/client";
import { fetchJson } from "@/lib/query/fetch-json";

/**
 * The password sheet has two shapes for one route: an account that already has
 * a password must prove it, and a migrated passkey-only account has none to
 * prove. Sending `currentPassword` in the second case would make the route
 * reject a save that is legitimate.
 */

const router = { refresh: vi.fn() };

vi.mock("next/navigation", () => ({ useRouter: () => router }));

vi.mock("@/lib/query/fetch-json", () => ({ fetchJson: vi.fn() }));

const request = fetchJson as unknown as Mock;

const close = vi.fn();

function renderSheet(hasPassword: boolean) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <PasswordSheet hasPassword={hasPassword} close={close} />
    </QueryClientProvider>,
  );
}

function saved(): unknown {
  const [url, init] = request.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("/api/settings/password");
  expect(init.method).toBe("PUT");
  return JSON.parse(String(init.body)) as unknown;
}

beforeEach(() => {
  resetUi();
  router.refresh.mockClear();
  close.mockClear();
  request.mockReset();
  request.mockResolvedValue({ ok: true, sessionsRevoked: 0 });
});

afterEach(() => {
  cleanup();
  resetUi();
});

describe("password sheet", () => {
  it("sets a first password without asking for one that does not exist", async () => {
    const user = userEvent.setup();
    renderSheet(false);

    expect(screen.queryByTestId("current-password-input")).toBeNull();

    await user.type(screen.getByTestId("new-password-input"), "correct horse battery");
    await user.click(screen.getByTestId("save-password"));

    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(saved()).toEqual({ newPassword: "correct horse battery" });
    expect(router.refresh).toHaveBeenCalled();
  });

  it("sends both passwords when the account already has one", async () => {
    const user = userEvent.setup();
    request.mockResolvedValue({ ok: true, sessionsRevoked: 2 });
    renderSheet(true);

    await user.type(screen.getByTestId("current-password-input"), "old pass phrase");
    await user.type(screen.getByTestId("new-password-input"), "correct horse battery");
    await user.click(screen.getByTestId("save-password"));

    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(saved()).toEqual({
      currentPassword: "old pass phrase",
      newPassword: "correct horse battery",
    });
    expect(getUiState().toastMessage).toBe("Other devices were signed out.");
  });

  it("refuses a short new password before sending anything", async () => {
    const user = userEvent.setup();
    renderSheet(false);

    await user.type(screen.getByTestId("new-password-input"), "elevenchar");
    await user.click(screen.getByTestId("save-password"));

    expect((await screen.findByTestId("password-error")).textContent).toBe(
      "Use at least 12 characters.",
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps the sheet open and shows why the route refused", async () => {
    const user = userEvent.setup();
    request.mockRejectedValue(new HttpError(401, "Current password is incorrect."));
    renderSheet(true);

    await user.type(screen.getByTestId("current-password-input"), "wrong pass phrase");
    await user.type(screen.getByTestId("new-password-input"), "correct horse battery");
    await user.click(screen.getByTestId("save-password"));

    expect((await screen.findByTestId("password-error")).textContent).toBe(
      "Current password is incorrect.",
    );
    expect(close).not.toHaveBeenCalled();
  });
});
