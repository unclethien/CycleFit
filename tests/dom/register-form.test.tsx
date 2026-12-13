import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { RegisterForm } from "@/features/auth/register-form";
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
 * Registration creates the account from a username, a name and a password.
 *
 * The contract worth pinning is which requests leave the screen: a password
 * the shared schema already refuses must not reach the route at all, and the
 * one success path is an account transition — begun before the account is
 * created, verified with the server — ending in a fresh install walkthrough
 * document.
 */

vi.mock("next/navigation", () => ({
  usePathname: () => "/register",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("@/lib/query/fetch-json", () => ({ fetchJson: vi.fn() }));

const request = fetchJson as unknown as Mock;

const REGISTER_URL = "/api/auth/password/register";

function registrations(): unknown[] {
  return request.mock.calls
    .filter((call) => call[0] === REGISTER_URL)
    .map((call) => JSON.parse(String((call[1] as RequestInit).body)) as unknown);
}

function modeReads(): number {
  return request.mock.calls.filter((call) => call[0] === "/api/auth/registration-mode")
    .length;
}

/**
 * `mode` is the instance's answer, or a function standing in for the request
 * when a test needs it to fail.
 */
function renderForm(
  mode: boolean | (() => Promise<{ bootstrap: boolean }>),
  onRegister?: () => Promise<unknown>,
) {
  request.mockImplementation((url: string) => {
    if (url === "/api/auth/registration-mode") {
      return typeof mode === "boolean" ? Promise.resolve({ bootstrap: mode }) : mode();
    }
    if (url === REGISTER_URL) {
      if (onRegister) return onRegister();
      answerSession(signedInAs("sam"));
      return Promise.resolve({ ok: true, isFirstUser: mode === true });
    }
    return Promise.reject(new Error(`unexpected request: ${url}`));
  });

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <RegisterForm />
    </QueryClientProvider>,
    { wrapper: TestAccountProvider },
  );
}

async function fillAccount(
  user: ReturnType<typeof userEvent.setup>,
  fields: { username: string; displayName: string; password: string },
) {
  await user.type(screen.getByTestId("username-input"), fields.username);
  await user.type(screen.getByTestId("display-name-input"), fields.displayName);
  await user.type(screen.getByTestId("password-input"), fields.password);
}

beforeEach(() => {
  allowDocumentReplacement();
  request.mockReset();
});

afterEach(() => {
  resetTestAccount();
});

describe("register form", () => {
  it("asks for an invite only when the instance is past its first user", async () => {
    renderForm(true);

    await screen.findByText("Set up CycleFit");
    expect(screen.queryByTestId("invite-input")).toBeNull();

    cleanup();
    renderForm(false);

    await screen.findByTestId("invite-input");
    expect(screen.getByText("Create your account")).toBeTruthy();
  });

  it("still asks for an invite when the sign-up mode can't be read, and checks again on request", async () => {
    const user = userEvent.setup();
    let fail = true;
    renderForm(() =>
      fail
        ? Promise.reject(new HttpError(503, "Service unavailable."))
        : Promise.resolve({ bootstrap: false }),
    );

    const invite = await screen.findByTestId("invite-input");
    // The note is read with the field, not only seen near it.
    expect(
      document.getElementById(invite.getAttribute("aria-describedby") ?? "")?.dataset
        .testid,
    ).toBe("registration-mode-error");
    expect((screen.getByTestId("register-button") as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(modeReads()).toBe(1);

    fail = false;
    await user.click(screen.getByTestId("registration-mode-retry"));

    await waitFor(() =>
      expect(screen.queryByTestId("registration-mode-retry")).toBeNull(),
    );
    expect(modeReads()).toBe(2);
    expect(screen.getByTestId("invite-input")).toBeTruthy();
  });

  it("sends the invite typed while the mode is unknown, and none when left blank", async () => {
    const user = userEvent.setup();
    renderForm(() => Promise.reject(new HttpError(503, "Service unavailable.")));
    await screen.findByTestId("invite-input");

    await fillAccount(user, {
      username: "sam",
      displayName: "Sam",
      password: "correct horse battery",
    });
    await user.click(screen.getByTestId("register-button"));
    await waitFor(() => expect(registrations()).toHaveLength(1));
    expect(registrations()[0]).toEqual({
      username: "sam",
      displayName: "Sam",
      password: "correct horse battery",
    });

    cleanup();
    resetTestAccount();
    allowDocumentReplacement();
    request.mockReset();
    renderForm(() => Promise.reject(new HttpError(503, "Service unavailable.")));
    await screen.findByTestId("invite-input");

    await fillAccount(user, {
      username: "sam",
      displayName: "Sam",
      password: "correct horse battery",
    });
    await user.type(screen.getByTestId("invite-input"), " t0k ");
    await user.click(screen.getByTestId("register-button"));
    await waitFor(() => expect(registrations()).toHaveLength(1));
    expect(registrations()[0]).toEqual({
      username: "sam",
      displayName: "Sam",
      password: "correct horse battery",
      inviteToken: "t0k",
    });
  });

  it("refuses a username with a space and a short password at their fields without a request", async () => {
    const user = userEvent.setup();
    renderForm(true);
    await screen.findByText("Set up CycleFit");

    await fillAccount(user, {
      username: "bad name",
      displayName: "Sam",
      password: "correct horse battery",
    });
    await user.click(screen.getByTestId("register-button"));

    expect((await screen.findByTestId("username-error")).textContent).toContain(
      "lowercase letters",
    );
    expect(screen.queryByTestId("auth-error")).toBeNull();
    expect(registrations()).toEqual([]);

    await user.clear(screen.getByTestId("username-input"));
    await user.type(screen.getByTestId("username-input"), "sam");
    await user.clear(screen.getByTestId("password-input"));
    await user.type(screen.getByTestId("password-input"), "elevenchar");
    await user.click(screen.getByTestId("register-button"));

    expect((await screen.findByTestId("password-error")).textContent).toBe(
      "Use at least 12 characters.",
    );
    expect(screen.queryByTestId("auth-error")).toBeNull();
    expect(registrations()).toEqual([]);
  });

  it("reports every invalid field at once at its field and focuses the first", async () => {
    const user = userEvent.setup();
    renderForm(true);
    await screen.findByText("Set up CycleFit");

    await user.click(screen.getByTestId("register-button"));

    const usernameError = await screen.findByTestId("username-error");
    const displayNameError = screen.getByTestId("display-name-error");
    const passwordError = screen.getByTestId("password-error");

    expect(usernameError.id).toBeTruthy();
    expect(displayNameError.id).toBeTruthy();
    expect(passwordError.id).toBeTruthy();
    expect(screen.getByTestId("username-input").getAttribute("aria-describedby")).toBe(
      usernameError.id,
    );
    expect(
      screen.getByTestId("display-name-input").getAttribute("aria-describedby"),
    ).toBe(displayNameError.id);
    expect(screen.getByTestId("password-input").getAttribute("aria-describedby")).toBe(
      passwordError.id,
    );
    expect(document.activeElement).toBe(screen.getByTestId("username-input"));
    expect(screen.queryByTestId("auth-error")).toBeNull();
    expect(registrations()).toEqual([]);

    await user.type(screen.getByTestId("username-input"), "sam");
    await user.type(screen.getByTestId("password-input"), "short");
    await user.click(screen.getByTestId("register-button"));

    expect(screen.queryByTestId("username-error")).toBeNull();
    expect(await screen.findByTestId("display-name-error")).toBeDefined();
    expect(screen.getByTestId("password-error").textContent).toBe(
      "Use at least 12 characters.",
    );
    expect(document.activeElement).toBe(screen.getByTestId("display-name-input"));

    await user.type(screen.getByTestId("display-name-input"), "Sam");
    await user.click(screen.getByTestId("register-button"));

    expect(screen.queryByTestId("display-name-error")).toBeNull();
    expect(await screen.findByTestId("password-error")).toBeDefined();
    expect(document.activeElement).toBe(screen.getByTestId("password-input"));
    expect(registrations()).toEqual([]);
  });

  it("reports a password matching the username at the password field", async () => {
    const user = userEvent.setup();
    renderForm(true);
    await screen.findByText("Set up CycleFit");

    await fillAccount(user, {
      username: "samthelifter",
      displayName: "Sam",
      password: "samthelifter",
    });
    await user.click(screen.getByTestId("register-button"));

    expect((await screen.findByTestId("password-error")).textContent).toBe(
      "Choose something other than your username.",
    );
    expect(document.activeElement).toBe(screen.getByTestId("password-input"));
    expect(screen.queryByTestId("auth-error")).toBeNull();
    expect(registrations()).toEqual([]);
  });

  it("maps server validation boilerplate to a plain sentence", async () => {
    const user = userEvent.setup();
    let failMode: "validation" | "internal" = "validation";
    renderForm(true, () =>
      Promise.reject(
        failMode === "validation"
          ? new HttpError(400, "Request body failed validation.")
          : new HttpError(500, "Request failed (500)"),
      ),
    );
    await screen.findByText("Set up CycleFit");

    await fillAccount(user, {
      username: "sam",
      displayName: "Sam",
      password: "correct horse battery",
    });
    await user.click(screen.getByTestId("register-button"));

    const error = await screen.findByTestId("auth-error");
    expect(error.textContent).not.toContain("Request body failed validation.");
    expect(error.textContent).toBe("Check your details and try again.");

    failMode = "internal";
    await user.click(screen.getByTestId("register-button"));

    await waitFor(() =>
      expect(screen.getByTestId("auth-error").textContent).toBe(
        "Could not create your account right now. Try again.",
      ),
    );
  });

  it("reveals the password on demand and hides it again", async () => {
    const user = userEvent.setup();
    renderForm(true);
    await screen.findByText("Set up CycleFit");

    const field = screen.getByTestId("password-input");
    const toggle = screen.getByTestId("password-input-toggle");
    expect(field.getAttribute("type")).toBe("password");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");

    await user.click(toggle);
    expect(screen.getByTestId("password-input").getAttribute("type")).toBe("text");
    expect(
      screen.getByTestId("password-input-toggle").getAttribute("aria-pressed"),
    ).toBe("true");

    await user.click(screen.getByTestId("password-input-toggle"));
    expect(screen.getByTestId("password-input").getAttribute("type")).toBe("password");
  });

  it("shows the server's refusal of a taken username at the username field", async () => {
    const user = userEvent.setup();
    renderForm(true, () =>
      Promise.reject(new HttpError(409, "That username is taken.")),
    );
    await screen.findByText("Set up CycleFit");

    await fillAccount(user, {
      username: "sam",
      displayName: "Sam",
      password: "correct horse battery",
    });
    await user.click(screen.getByTestId("register-button"));

    const message = await screen.findByTestId("username-error");
    const field = screen.getByTestId("username-input");
    expect(message.textContent).toBe("That username is taken.");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toBe(message.id);
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(screen.queryByTestId("auth-error")).toBeNull();
    expect(documentReplacements()).toEqual([]);

    // Editing the name clears the refusal it was about.
    await user.type(field, "x");
    expect(screen.queryByTestId("username-error")).toBeNull();
  });

  it("sends the trimmed account and continues to the install walkthrough", async () => {
    const user = userEvent.setup();
    renderForm(true);
    await screen.findByText("Set up CycleFit");

    await fillAccount(user, {
      username: " Sam ",
      displayName: " Sam ",
      password: "correct horse battery",
    });
    await user.click(screen.getByTestId("register-button"));

    await waitFor(() => expect(documentReplacements()).toEqual(["/install"]));
    expect(registrations()).toEqual([
      {
        username: "sam",
        displayName: "Sam",
        password: "correct horse battery",
      },
    ]);
  });

  it("creates the account once when Enter is pressed in a field", async () => {
    const user = userEvent.setup();
    renderForm(true);
    await screen.findByText("Set up CycleFit");

    await fillAccount(user, {
      username: "sam",
      displayName: "Sam",
      password: "correct horse battery",
    });
    await user.type(screen.getByTestId("password-input"), "{Enter}");

    await waitFor(() => expect(documentReplacements()).toEqual(["/install"]));
    expect(registrations()).toHaveLength(1);
  });

  it("does not submit when the reveal toggle is pressed", async () => {
    const user = userEvent.setup();
    renderForm(true);
    await screen.findByText("Set up CycleFit");

    await fillAccount(user, {
      username: "sam",
      displayName: "Sam",
      password: "correct horse battery",
    });
    await user.click(screen.getByTestId("password-input-toggle"));

    expect(registrations()).toEqual([]);
    expect(documentReplacements()).toEqual([]);
  });

  it("points the refused field at the message explaining it and focuses it", async () => {
    const user = userEvent.setup();
    renderForm(true);
    await screen.findByText("Set up CycleFit");

    await fillAccount(user, {
      username: "bad name",
      displayName: "Sam",
      password: "correct horse battery",
    });
    await user.type(screen.getByTestId("username-input"), "{Enter}");

    const message = await screen.findByTestId("username-error");
    const field = screen.getByTestId("username-input");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toBe(message.id);
    expect(message.id).toBeTruthy();
    expect(document.activeElement).toBe(field);
    expect(screen.queryByTestId("auth-error")).toBeNull();
    expect(
      screen.getByTestId("display-name-input").getAttribute("aria-describedby"),
    ).toBeNull();
    expect(registrations()).toEqual([]);
  });

  it("refuses a second submission while the first is in flight", async () => {
    const user = userEvent.setup();
    let release = (): void => {};
    renderForm(
      true,
      () =>
        new Promise((resolve) => {
          release = () => {
            answerSession(signedInAs("sam"));
            resolve({ ok: true, isFirstUser: true });
          };
        }),
    );
    await screen.findByText("Set up CycleFit");

    await fillAccount(user, {
      username: "sam",
      displayName: "Sam",
      password: "correct horse battery",
    });
    await user.type(screen.getByTestId("password-input"), "{Enter}");
    await waitFor(() => expect(registrations()).toHaveLength(1));

    await user.type(screen.getByTestId("password-input"), "{Enter}");
    await user.click(screen.getByTestId("register-button"));
    expect(registrations()).toHaveLength(1);

    release();
    await waitFor(() => expect(documentReplacements()).toEqual(["/install"]));
  });

  it("begins the account transition before the account is created", async () => {
    const user = userEvent.setup();
    const seen: unknown[] = [];
    renderForm(true, async () => {
      seen.push(testAccountCoordinator().getState());
      answerSession(signedInAs("sam"));
      return { ok: true, isFirstUser: true };
    });
    await screen.findByText("Set up CycleFit");

    await fillAccount(user, {
      username: "sam",
      displayName: "Sam",
      password: "correct horse battery",
    });
    await user.click(screen.getByTestId("register-button"));

    await waitFor(() => expect(documentReplacements()).toEqual(["/install"]));
    expect(seen).toEqual([{ ownerId: null, epoch: 1, status: "checking" }]);
  });

  it("stays usable after the server refuses the account", async () => {
    const user = userEvent.setup();
    let refuse = true;
    renderForm(true, async () => {
      if (refuse) throw new HttpError(409, "That username is taken.");
      answerSession(signedInAs("sam"));
      return { ok: true, isFirstUser: true };
    });
    await screen.findByText("Set up CycleFit");

    await fillAccount(user, {
      username: "sam",
      displayName: "Sam",
      password: "correct horse battery",
    });
    await user.click(screen.getByTestId("register-button"));
    await screen.findByTestId("username-error");
    expect(testAccountCoordinator().isBlocked()).toBe(false);

    refuse = false;
    await user.click(screen.getByTestId("register-button"));

    await waitFor(() => expect(documentReplacements()).toEqual(["/install"]));
    expect(registrations()).toHaveLength(2);
  });
});
