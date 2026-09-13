import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { LoginForm } from "@/features/auth/login-form";
import { HttpError } from "@/lib/query/client";
import { fetchJson } from "@/lib/query/fetch-json";

/**
 * Sign-in has two doors to the same destination: the password form and the
 * discoverable passkey ceremony. Both have to land on `/today` with the server
 * re-rendered, and every password failure has to read as the one generic
 * message the route returns.
 */

const router = { push: vi.fn(), refresh: vi.fn() };
const ceremony = {
  pending: false,
  error: null as string | null,
  register: vi.fn(async () => true),
  authenticate: vi.fn(async () => true),
};

vi.mock("next/navigation", () => ({ useRouter: () => router }));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("@/features/auth/use-passkey-ceremony", () => ({
  usePasskeyCeremony: () => ceremony,
}));

vi.mock("@/lib/query/fetch-json", () => ({ fetchJson: vi.fn() }));

const request = fetchJson as unknown as Mock;

function renderForm() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <LoginForm />
    </QueryClientProvider>,
  );
}

async function fillCredentials(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByTestId("username-input"), "sam");
  await user.type(screen.getByTestId("password-input"), "correct horse battery");
}

beforeEach(() => {
  router.push.mockClear();
  router.refresh.mockClear();
  ceremony.authenticate.mockClear();
  ceremony.authenticate.mockResolvedValue(true);
  ceremony.error = null;
  request.mockReset();
  request.mockResolvedValue({ ok: true });
});

describe("login form", () => {
  it("posts the typed credentials and continues to today", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillCredentials(user);
    await user.click(screen.getByTestId("signin-button"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));
    const [url, init] = request.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/password/login");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      username: "sam",
      password: "correct horse battery",
    });
    expect(router.refresh).toHaveBeenCalled();
  });

  it("shows the route's one generic failure", async () => {
    const user = userEvent.setup();
    request.mockRejectedValue(new HttpError(401, "Sign-in failed."));
    renderForm();

    await fillCredentials(user);
    await user.click(screen.getByTestId("signin-button"));

    expect((await screen.findByTestId("auth-error")).textContent).toBe(
      "Sign-in failed.",
    );
    expect(router.push).not.toHaveBeenCalled();
  });

  it("signs in with a passkey without touching the password route", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByTestId("passkey-signin-button"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));
    expect(ceremony.authenticate).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveBeenCalled();
    expect(router.refresh).toHaveBeenCalled();
  });

  it("stays put when the passkey ceremony fails", async () => {
    const user = userEvent.setup();
    ceremony.authenticate.mockResolvedValue(false);
    renderForm();

    await user.click(screen.getByTestId("passkey-signin-button"));

    await waitFor(() => expect(ceremony.authenticate).toHaveBeenCalled());
    expect(router.push).not.toHaveBeenCalled();
  });

  it("signs in once when Enter is pressed in the password field", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillCredentials(user);
    await user.type(screen.getByTestId("password-input"), "{Enter}");

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("signs in from the username field too", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillCredentials(user);
    await user.type(screen.getByTestId("username-input"), "{Enter}");

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("does not sign in when the reveal toggle or the passkey button is pressed", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillCredentials(user);
    await user.click(screen.getByTestId("password-input-toggle"));
    expect(request).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("passkey-signin-button"));
    await waitFor(() => expect(ceremony.authenticate).toHaveBeenCalled());
    expect(request).not.toHaveBeenCalled();
  });

  it("refuses a second submission while the first is in flight", async () => {
    const user = userEvent.setup();
    let release = (): void => {};
    request.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true });
        }),
    );
    renderForm();

    await fillCredentials(user);
    await user.type(screen.getByTestId("password-input"), "{Enter}");
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));

    await user.type(screen.getByTestId("password-input"), "{Enter}");
    await user.click(screen.getByTestId("signin-button"));
    expect(request).toHaveBeenCalledTimes(1);

    release();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));
  });
});
