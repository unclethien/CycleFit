import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import {
  deviceClearFlag,
  type DeviceClearFlag,
} from "@/features/auth/device-clear-notice";
import { LoginForm } from "@/features/auth/login-form";
import { HttpError } from "@/lib/query/client";
import { fetchJson } from "@/lib/query/fetch-json";
import {
  allowDocumentReplacement,
  answerSession,
  documentReplacements,
  resetTestAccount,
  signedInAs,
  TestAccountProvider,
  testAccountCoordinator,
} from "../fixtures/account-provider";

/**
 * Sign-in has two doors to the same destination: the password form and the
 * discoverable passkey ceremony. Both are one account transition — begun before
 * the credentials leave, verified with the server, ended by a fresh `/today`
 * document — and every password failure has to read as the one generic message
 * the route returns, on a form that is still there to try again.
 */

const ceremony = {
  pending: false,
  error: null as string | null,
  register: vi.fn(async () => true),
  authenticate: vi.fn(async () => true),
};

vi.mock("next/navigation", () => ({ usePathname: () => "/login" }));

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

function renderForm(deviceClear: DeviceClearFlag | null = null) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <LoginForm deviceClear={deviceClear} />
    </QueryClientProvider>,
    { wrapper: TestAccountProvider },
  );
}

async function fillCredentials(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByTestId("username-input"), "sam");
  await user.type(screen.getByTestId("password-input"), "correct horse battery");
}

/** What the server does with a sign-in it accepts: the session is now sam's. */
async function acceptSignIn(): Promise<{ ok: true }> {
  answerSession(signedInAs("sam"));
  return { ok: true };
}

beforeEach(() => {
  allowDocumentReplacement();
  ceremony.authenticate.mockReset();
  ceremony.authenticate.mockImplementation(async () => {
    answerSession(signedInAs("sam"));
    return true;
  });
  ceremony.error = null;
  request.mockReset();
  request.mockImplementation(acceptSignIn);
});

afterEach(() => {
  resetTestAccount();
});

describe("login form", () => {
  it("posts the typed credentials and continues to today", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillCredentials(user);
    await user.click(screen.getByTestId("signin-button"));

    await waitFor(() => expect(documentReplacements()).toEqual(["/today"]));
    const [url, init] = request.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/password/login");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      username: "sam",
      password: "correct horse battery",
    });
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
    expect(documentReplacements()).toEqual([]);
  });

  it("reports empty fields at each field, links them, focuses the first, and sends nothing", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByTestId("signin-button"));

    const usernameInput = screen.getByTestId("username-input");
    const passwordInput = screen.getByTestId("password-input");
    const usernameError = await screen.findByTestId("username-error");
    const passwordError = screen.getByTestId("password-error");

    expect(usernameError.textContent).toMatch(/username/i);
    expect(passwordError.textContent).toMatch(/password/i);
    expect(usernameError.id).toBeTruthy();
    expect(passwordError.id).toBeTruthy();
    expect(usernameInput.getAttribute("aria-invalid")).toBe("true");
    expect(usernameInput.getAttribute("aria-describedby")).toBe(usernameError.id);
    expect(passwordInput.getAttribute("aria-invalid")).toBe("true");
    expect(passwordInput.getAttribute("aria-describedby")).toBe(passwordError.id);
    expect(document.activeElement).toBe(usernameInput);
    expect(screen.queryByTestId("auth-error")).toBeNull();
    expect(request).not.toHaveBeenCalled();

    await user.type(usernameInput, "sam");
    expect(screen.queryByTestId("username-error")).toBeNull();

    await user.click(screen.getByTestId("signin-button"));
    expect(screen.queryByTestId("username-error")).toBeNull();
    expect(await screen.findByTestId("password-error")).toBeDefined();
    expect(document.activeElement).toBe(passwordInput);
    expect(request).not.toHaveBeenCalled();
  });

  it("does not enforce the password length rule on sign-in", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.type(screen.getByTestId("username-input"), "sam");
    await user.type(screen.getByTestId("password-input"), "x");
    await user.click(screen.getByTestId("signin-button"));

    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("password-error")).toBeNull();
  });

  it("maps server validation and internal failures to plain sentences", async () => {
    const user = userEvent.setup();
    request.mockRejectedValueOnce(
      new HttpError(400, "Request body failed validation."),
    );
    renderForm();

    await user.type(screen.getByTestId("username-input"), "bad name");
    await user.type(screen.getByTestId("password-input"), "x");
    await user.click(screen.getByTestId("signin-button"));

    expect((await screen.findByTestId("auth-error")).textContent).toBe(
      "Sign-in failed.",
    );

    request.mockRejectedValueOnce(new HttpError(500, "Request failed (500)"));
    await user.click(screen.getByTestId("signin-button"));

    await waitFor(() =>
      expect(screen.getByTestId("auth-error").textContent).toBe(
        "Could not sign in right now. Try again.",
      ),
    );
  });

  it("signs in with a passkey without touching the password route", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByTestId("passkey-signin-button"));

    await waitFor(() => expect(documentReplacements()).toEqual(["/today"]));
    expect(ceremony.authenticate).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveBeenCalled();
  });

  it("stays put when the passkey ceremony fails", async () => {
    const user = userEvent.setup();
    ceremony.authenticate.mockResolvedValue(false);
    renderForm();

    await user.click(screen.getByTestId("passkey-signin-button"));

    await waitFor(() => expect(ceremony.authenticate).toHaveBeenCalled());
    expect(documentReplacements()).toEqual([]);
  });

  it("shows a passkey error when the ceremony returns one", async () => {
    const user = userEvent.setup();
    ceremony.error = "Passkey sign-in cancelled.";
    ceremony.authenticate.mockResolvedValue(false);
    renderForm();

    await user.click(screen.getByTestId("passkey-signin-button"));

    await waitFor(() => expect(ceremony.authenticate).toHaveBeenCalled());
    expect((await screen.findByTestId("auth-error")).textContent).toBe(
      "Passkey sign-in cancelled.",
    );
    expect(documentReplacements()).toEqual([]);
  });

  it("signs in once when Enter is pressed in the password field", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillCredentials(user);
    await user.type(screen.getByTestId("password-input"), "{Enter}");

    await waitFor(() => expect(documentReplacements()).toEqual(["/today"]));
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("signs in from the username field too", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillCredentials(user);
    await user.type(screen.getByTestId("username-input"), "{Enter}");

    await waitFor(() => expect(documentReplacements()).toEqual(["/today"]));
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
          release = () => resolve(acceptSignIn());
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
    await waitFor(() => expect(documentReplacements()).toEqual(["/today"]));
  });

  it("begins the account transition before the credentials leave", async () => {
    const user = userEvent.setup();
    const seen: unknown[] = [];
    request.mockImplementation(async () => {
      seen.push(testAccountCoordinator().getState());
      return acceptSignIn();
    });
    renderForm();

    await fillCredentials(user);
    await user.click(screen.getByTestId("signin-button"));

    await waitFor(() => expect(documentReplacements()).toEqual(["/today"]));
    // A new epoch with nobody in it: whatever this document held is out of
    // reach before any session can change.
    expect(seen).toEqual([{ ownerId: null, epoch: 1, status: "checking" }]);
    expect(testAccountCoordinator().getState()).toMatchObject({ ownerId: "sam" });
  });

  it("keeps the form usable after a refused sign-in", async () => {
    const user = userEvent.setup();
    request.mockRejectedValueOnce(new HttpError(401, "Sign-in failed."));
    renderForm();

    await fillCredentials(user);
    await user.click(screen.getByTestId("signin-button"));
    expect((await screen.findByTestId("auth-error")).textContent).toBe(
      "Sign-in failed.",
    );
    expect(testAccountCoordinator().isBlocked()).toBe(false);

    await user.click(screen.getByTestId("signin-button"));

    await waitFor(() => expect(documentReplacements()).toEqual(["/today"]));
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("begins the transition for a passkey too, and lands on today", async () => {
    const user = userEvent.setup();
    const seen: unknown[] = [];
    ceremony.authenticate.mockImplementation(async () => {
      seen.push(testAccountCoordinator().getState().status);
      answerSession(signedInAs("sam"));
      return true;
    });
    renderForm();

    await user.click(screen.getByTestId("passkey-signin-button"));

    await waitFor(() => expect(documentReplacements()).toEqual(["/today"]));
    expect(seen).toEqual(["checking"]);
  });
});

describe("after a sign-out that could not clear this device", () => {
  it("says the data may still be here and how to remove it", () => {
    renderForm("failed");

    const notice = screen.getByTestId("device-clear-notice");
    expect(notice.textContent).toContain("may still be on this device");
    expect(notice.textContent).toContain("Sign out and clear this device");
  });

  it("says the removal was still waiting when it timed out", () => {
    renderForm("timed-out");

    const notice = screen.getByTestId("device-clear-notice");
    expect(notice.textContent).toContain("may still be on this device");
    expect(notice.textContent).toContain("other CycleFit tabs");
  });

  it("shows nothing after a clean sign-out", () => {
    renderForm();

    expect(screen.queryByTestId("device-clear-notice")).toBeNull();
  });

  it("accepts only the two outcomes it knows from the address", () => {
    expect(deviceClearFlag("failed")).toBe("failed");
    expect(deviceClearFlag("timed-out")).toBe("timed-out");
    // Anything else in the address is ignored, never shown.
    for (const value of [
      undefined,
      "",
      "cleared",
      "FAILED",
      "<b>failed</b>",
      ["failed", "timed-out"],
      ["failed"],
    ]) {
      expect(deviceClearFlag(value)).toBeNull();
    }
  });
});
