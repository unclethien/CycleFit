import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { confirmIdentity } from "@/features/auth/confirm-identity";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";

/**
 * The "confirm it's you" sheet.
 *
 * It resolves a promise the caller is waiting on, so each way out has to settle
 * it exactly once: true after the server accepted the proof, false for Cancel
 * and for a dismissal with no button at all. A refusal keeps the sheet open
 * with the server's words, so the person can try again.
 */

const browser = vi.hoisted(() => ({ startAuthentication: vi.fn() }));

vi.mock("@simplewebauthn/browser", () => ({
  startAuthentication: browser.startAuthentication,
}));

let sent: { url: string; body: unknown }[] = [];
let reauthStatus = 200;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  resetUi();
  sent = [];
  reauthStatus = 200;
  browser.startAuthentication.mockReset();
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      sent.push({ url, body });
      if (url === "/api/auth/reauthenticate") {
        return Promise.resolve(
          reauthStatus === 200
            ? json({ ok: true })
            : json(
                {
                  error: {
                    code: "unauthorized",
                    message: "That didn't confirm it's you.",
                  },
                },
                reauthStatus,
              ),
        );
      }
      if (url === "/api/auth/webauthn/options") {
        return Promise.resolve(json({ challenge: "c", rpId: "localhost" }));
      }
      return Promise.resolve(json({ ok: true }));
    }),
  );
  render(<Sheets />);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("confirmIdentity", () => {
  it("resolves true after the server accepts the password", async () => {
    const user = userEvent.setup();
    const result = confirmIdentity({ hasPassword: true });

    const dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByTestId("confirm-password-input"),
      "right-password",
    );
    await user.click(within(dialog).getByTestId("confirm-with-password"));

    await expect(result).resolves.toBe(true);
    expect(sent).toContainEqual({
      url: "/api/auth/reauthenticate",
      body: { kind: "password", password: "right-password" },
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("does not offer a password to an account that has none", async () => {
    const result = confirmIdentity({ hasPassword: false });
    const user = userEvent.setup();

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByTestId("confirm-password-input")).toBeNull();
    expect(within(dialog).queryByTestId("confirm-with-password")).toBeNull();
    expect(within(dialog).getByTestId("confirm-with-passkey")).toBeTruthy();

    await user.click(within(dialog).getByTestId("cancel-confirm-identity"));
    await expect(result).resolves.toBe(false);
  });

  it("keeps the sheet open with the server's words when the password is wrong", async () => {
    const user = userEvent.setup();
    reauthStatus = 401;
    let settled: boolean | null = null;
    void confirmIdentity({ hasPassword: true }).then((value) => {
      settled = value;
    });

    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByTestId("confirm-password-input"), "wrong");
    await user.click(within(dialog).getByTestId("confirm-with-password"));

    const error = await within(dialog).findByTestId("confirm-identity-error");
    expect(error.textContent).toContain("didn't confirm");
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(settled).toBeNull();
  });

  it("resolves false on Cancel", async () => {
    const user = userEvent.setup();
    const result = confirmIdentity({ hasPassword: true });

    await user.click(await screen.findByTestId("cancel-confirm-identity"));

    await expect(result).resolves.toBe(false);
    expect(sent).toEqual([]);
  });

  it("confirms with a passkey through the same endpoint", async () => {
    const user = userEvent.setup();
    browser.startAuthentication.mockResolvedValue({
      id: "cred",
      rawId: "cred",
      type: "public-key",
      response: {},
    });
    const result = confirmIdentity({ hasPassword: true });

    await user.click(await screen.findByTestId("confirm-with-passkey"));

    await expect(result).resolves.toBe(true);
    expect(sent.map((request) => request.url)).toEqual([
      "/api/auth/webauthn/options",
      "/api/auth/reauthenticate",
    ]);
    expect(sent[1]?.body).toMatchObject({ kind: "passkey" });
  });

  it("shows a fixed sentence, not the browser's own words, when the passkey fails", async () => {
    const user = userEvent.setup();
    browser.startAuthentication.mockRejectedValue(
      new Error("raw authenticator detail that should not be shown"),
    );
    void confirmIdentity({ hasPassword: true });

    await user.click(await screen.findByTestId("confirm-with-passkey"));

    const error = await screen.findByTestId("confirm-identity-error");
    expect(error.textContent).not.toContain("raw authenticator detail");
    expect(error.textContent?.length).toBeGreaterThan(0);
  });
});
