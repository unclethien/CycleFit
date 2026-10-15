import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SecurityScreen } from "@/features/settings/security-screen";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import {
  accountWrapper,
  allowDocumentReplacement,
  answerSession,
  documentReplacements,
  resetTestAccount,
} from "../fixtures/account-provider";

/**
 * The passkey rows used to rename through `window.prompt`; now a sheet does it,
 * so the contract worth pinning is which requests each sheet button sends and
 * that removal takes a second, deliberate tap.
 */

const router = { push: vi.fn(), refresh: vi.fn() };
const ceremony = {
  pending: false,
  error: null as string | null,
  register: vi.fn(async () => true),
  authenticate: vi.fn(async () => true),
};

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/settings/security",
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@/features/auth/use-passkey-ceremony", () => ({
  usePasskeyCeremony: () => ceremony,
}));

vi.mock("@/features/offline/sync-engine-provider", () => ({
  resetSyncEngine: vi.fn(),
}));

const PASSKEYS = {
  passkeys: [
    {
      id: "pk1",
      label: "Phone",
      deviceType: "multiDevice",
      backedUp: true,
      createdAt: "2026-08-01T00:00:00.000Z",
      lastUsedAt: "2026-09-01T00:00:00.000Z",
    },
    {
      id: "pk2",
      label: null,
      deviceType: "singleDevice",
      backedUp: false,
      createdAt: "2026-08-15T00:00:00.000Z",
      lastUsedAt: null,
    },
  ],
};

const INVITES = {
  invites: [
    {
      id: "inv1",
      label: null,
      expiresAt: "2026-09-12T00:00:00.000Z",
      usedAt: null,
      createdAt: "2026-09-05T00:00:00.000Z",
    },
  ],
};

let sent: { method: string; url: string; body: unknown }[] = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderScreen(isAdmin = true, hasPassword = true) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        sent.push({ method, url, body });
      }
      if (url === "/api/settings/passkeys") return Promise.resolve(json(PASSKEYS));
      if (url === "/api/settings/invites" && method === "GET") {
        return Promise.resolve(json(INVITES));
      }
      if (url === "/api/settings/invites" && method === "POST") {
        return Promise.resolve(
          json({ inviteUrl: "https://gym.test/register?invite=t0k" }),
        );
      }
      if (url === "/api/auth/logout") return Promise.resolve(json({ ok: true }));
      return Promise.resolve(json({ ok: true }));
    }),
  );

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <SecurityScreen
        displayName="Sam"
        username="sam"
        hasPassword={hasPassword}
        isAdmin={isAdmin}
      />
      <Sheets />
    </QueryClientProvider>,
    { wrapper: accountWrapper("user-sam") },
  );
}

beforeEach(() => {
  resetUi();
  sent = [];
  router.push.mockClear();
  router.refresh.mockClear();
});

afterEach(() => {
  resetTestAccount();
  cleanup();
  vi.unstubAllGlobals();
});

describe("security screen", () => {
  it("carries the same name as the Settings row that opens it", () => {
    renderScreen();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Sign-in and security",
    );
  });

  it("lists passkeys as rows and renames one through its sheet", async () => {
    const user = userEvent.setup();
    renderScreen();

    const rows = await screen.findAllByTestId("passkey-row");
    expect(rows).toHaveLength(2);
    expect(rows[1]?.textContent).toContain("Passkey");
    expect(rows[0]?.textContent).toContain("synced");

    await user.click(rows[1]!);
    const dialog = await screen.findByRole("dialog");
    const input = within(dialog).getByTestId("passkey-label-input");
    // Nothing typed yet: there is no name to save.
    expect(within(dialog).getByTestId("rename-passkey")).toHaveProperty(
      "disabled",
      true,
    );

    await user.type(input, "  Laptop ");
    await user.click(within(dialog).getByTestId("rename-passkey"));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      method: "PATCH",
      url: "/api/settings/passkeys/pk2",
      body: { label: "Laptop" },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("removes a passkey only after the confirm sheet", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click((await screen.findAllByTestId("passkey-row"))[0]!);
    await user.click(await screen.findByTestId("remove-passkey"));
    // The confirm is a second sheet on top; nothing has been sent yet.
    expect(sent).toHaveLength(0);
    expect(screen.getAllByRole("dialog")).toHaveLength(2);

    await user.click(screen.getByTestId("confirm-remove-passkey"));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      method: "DELETE",
      url: "/api/settings/passkeys/pk1",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens the removal confirmation named, Remove on top and focus on Cancel", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click((await screen.findAllByTestId("passkey-row"))[0]!);
    await user.click(await screen.findByTestId("remove-passkey"));

    const dialog = screen.getByRole("dialog", { name: "Remove this passkey?" });
    const remove = within(dialog).getByTestId("confirm-remove-passkey");
    const cancel = within(dialog).getByTestId("cancel-remove-passkey");
    expect(
      remove.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(document.activeElement).toBe(cancel);
  });

  it("removes nothing when Enter is held on the button that opened the confirmation", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click((await screen.findAllByTestId("passkey-row"))[0]!);
    (await screen.findByTestId("remove-passkey")).focus();

    // The press that opens the confirmation keeps repeating inside it.
    await user.keyboard("{Enter>15/}");

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent.some((request) => request.method === "DELETE")).toBe(false);
  });

  it("shows a fresh invite once and hides the invite rows from non-admins", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(await screen.findByTestId("create-invite-button"));
    const fresh = await screen.findByTestId("fresh-invite");
    expect(fresh.textContent).toContain("/register?invite=");
    expect(sent[0]).toMatchObject({ method: "POST", url: "/api/settings/invites" });

    cleanup();
    renderScreen(false);
    await screen.findAllByTestId("passkey-row");
    expect(screen.queryByTestId("create-invite-button")).toBeNull();
    expect(screen.queryByTestId("invite-row")).toBeNull();
  });

  it("shows the sign-in name, the password state and opens the password sheet", async () => {
    const user = userEvent.setup();
    renderScreen(false, false);

    const usernameRow = await screen.findByTestId("username-row");
    expect(usernameRow.textContent).toContain("sam");
    expect(usernameRow.textContent).toContain("can't be changed");

    const passwordRow = screen.getByTestId("password-row");
    expect(passwordRow.textContent).toContain("Not set");

    await user.click(passwordRow);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Set a password")).toBeTruthy();
    expect(within(dialog).queryByTestId("current-password-input")).toBeNull();
  });

  it("signs out through the shared helper", async () => {
    const user = userEvent.setup();
    allowDocumentReplacement();
    renderScreen(false);
    const button = await screen.findByRole("button", { name: "Sign out" });

    // What the session endpoint says once the logout has landed.
    answerSession({ kind: "session", user: null });
    await user.click(button);

    // A fresh document, not a soft navigation: nothing rendered for this
    // account survives it.
    await waitFor(() => expect(documentReplacements()).toEqual(["/login"]));
    expect(sent[0]).toMatchObject({ method: "POST", url: "/api/auth/logout" });
  });
});
