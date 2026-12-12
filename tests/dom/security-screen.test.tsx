import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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
  notice: null as string | null,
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

const sync = vi.hoisted(() => ({ pendingCount: 0 }));

vi.mock("@/features/offline/sync-engine-provider", () => ({
  resetSyncEngine: vi.fn(),
  useSyncEngine: () => ({
    state: { initialized: true, pendingCount: sync.pendingCount, failedCount: 0 },
  }),
}));

const deviceData = vi.hoisted(() => ({
  unsynced: 0,
  count: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("@/lib/offline/device-data", () => ({
  countUnsyncedOperations: deviceData.count,
  removeDeviceData: deviceData.remove,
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

const SESSIONS = {
  sessions: [
    {
      id: "s1",
      current: true,
      createdAt: "2026-10-10T00:00:00.000Z",
      lastSeenAt: "2026-10-17T00:00:00.000Z",
    },
    {
      id: "s2",
      current: false,
      createdAt: "2026-09-01T00:00:00.000Z",
      lastSeenAt: null,
    },
  ],
};

let sent: { method: string; url: string; body: unknown }[] = [];
let passkeyPayload: unknown = PASSKEYS;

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
      if (url === "/api/settings/passkeys")
        return Promise.resolve(json(passkeyPayload));
      if (url === "/api/settings/sessions" && method === "GET") {
        return Promise.resolve(json(SESSIONS));
      }
      if (url === "/api/settings/sessions" && method === "DELETE") {
        return Promise.resolve(json({ ok: true, sessionsRevoked: 1 }));
      }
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
  sync.pendingCount = 0;
  sent = [];
  passkeyPayload = PASSKEYS;
  deviceData.count.mockReset();
  deviceData.count.mockImplementation(() => Promise.resolve(deviceData.unsynced));
  deviceData.remove.mockReset();
  deviceData.remove.mockResolvedValue(undefined);
  deviceData.unsynced = 0;
  ceremony.register.mockClear();
  ceremony.notice = null;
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

  it("revokes an invite only after the confirm sheet", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(await screen.findByRole("button", { name: "Revoke invite" }));
    // Asked, not sent: the link keeps working until the answer is yes.
    const dialog = await screen.findByRole("dialog", { name: "Revoke this invite?" });
    expect(sent).toHaveLength(0);
    expect(document.activeElement).toBe(
      within(dialog).getByTestId("revoke-invite-inv1-cancel"),
    );

    await user.click(within(dialog).getByTestId("revoke-invite-inv1-cancel"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Revoke invite" }));
    await user.click(await screen.findByTestId("revoke-invite-inv1-confirm"));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      method: "DELETE",
      url: "/api/settings/invites/inv1",
    });
  });

  it("asks before signing out and says how many changes are still on the device", async () => {
    sync.pendingCount = 3;
    const user = userEvent.setup();
    renderScreen();

    await user.click(await screen.findByTestId("sign-out"));
    const dialog = await screen.findByRole("dialog", { name: "Sign out?" });
    expect(dialog.textContent).toContain("3 changes have not synced yet");
    // Nothing has left the device until the answer is yes.
    expect(sent.some((request) => request.url === "/api/auth/logout")).toBe(false);

    await user.click(within(dialog).getByTestId("sign-out-sheet-cancel"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent.some((request) => request.url === "/api/auth/logout")).toBe(false);

    await user.click(screen.getByTestId("sign-out"));
    await user.click(await screen.findByTestId("sign-out-sheet-confirm"));
    await waitFor(() =>
      expect(sent.some((request) => request.url === "/api/auth/logout")).toBe(true),
    );
  });

  it("shows the sign-in name, the password state and opens the password sheet", async () => {
    const user = userEvent.setup();
    renderScreen(false, false);

    const usernameRow = await screen.findByTestId("username-row");
    expect(usernameRow.textContent).toContain("sam");
    expect(usernameRow.textContent).toContain("Can't be changed");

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
    await user.click(await screen.findByTestId("sign-out-sheet-confirm"));

    // A fresh document, not a soft navigation: nothing rendered for this
    // account survives it.
    await waitFor(() => expect(documentReplacements()).toEqual(["/login"]));
    expect(sent[0]).toMatchObject({ method: "POST", url: "/api/auth/logout" });
  });

  it("lists the signed-in devices and marks this one", async () => {
    renderScreen();

    const rows = await screen.findAllByTestId("session-row");

    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("This device");
    expect(rows[1]?.textContent).toContain("Another device");
  });

  it("signs the other devices out with one tap and no sheet", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(await screen.findByTestId("sign-out-others"));

    await waitFor(() =>
      expect(sent).toContainEqual({
        method: "DELETE",
        url: "/api/settings/sessions",
        body: undefined,
      }),
    );
    // It never touches this device's own session.
    expect(sent.some((request) => request.url === "/api/auth/logout")).toBe(false);
  });

  it("says so when a passkey was added in the last week", async () => {
    passkeyPayload = {
      passkeys: [
        {
          id: "pk-new",
          label: "New phone",
          deviceType: "multiDevice",
          backedUp: true,
          createdAt: new Date().toISOString(),
          lastUsedAt: null,
        },
      ],
    };
    renderScreen();

    const notice = await screen.findByTestId("new-passkey-notice");

    expect(notice.textContent).toContain("added in the last week");
  });

  it("stays quiet about passkeys that are not new", async () => {
    renderScreen();
    await screen.findAllByTestId("passkey-row");

    expect(screen.queryByTestId("new-passkey-notice")).toBeNull();
  });

  it("tells the person to tap Add again once the confirmation went through", async () => {
    ceremony.notice = "Confirmed. Tap Add a passkey to continue.";
    renderScreen();

    const notice = await screen.findByTestId("passkey-confirmed-notice");

    expect(notice.textContent).toBe("Confirmed. Tap Add a passkey to continue.");
    expect(notice.getAttribute("role")).toBe("status");
    // Nothing starts the prompt on its own: the add row is still the way in.
    expect(ceremony.register).not.toHaveBeenCalled();
    expect(screen.getByTestId("add-passkey-button")).toBeTruthy();
  });

  it("shows no confirmation notice by default", async () => {
    renderScreen();
    await screen.findByTestId("add-passkey-button");

    expect(screen.queryByTestId("passkey-confirmed-notice")).toBeNull();
  });

  it("hands the passkey ceremony a way to confirm identity", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(await screen.findByTestId("add-passkey-button"));

    expect(ceremony.register).toHaveBeenCalledTimes(1);
    const [options] = ceremony.register.mock.calls[0] as unknown as [
      { confirmIdentity?: unknown },
    ];
    expect(typeof options.confirmIdentity).toBe("function");
  });

  it("asks before clearing the device and cancelling does nothing", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(await screen.findByTestId("sign-out-clear-device"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Sign out and clear this device?")).toBeTruthy();

    await user.click(within(dialog).getByTestId("cancel-clear-device"));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent.some((request) => request.url === "/api/auth/logout")).toBe(false);
    expect(deviceData.remove).not.toHaveBeenCalled();
  });

  it("says how many unsynced changes the clear would lose", async () => {
    const user = userEvent.setup();
    deviceData.unsynced = 3;
    renderScreen();

    await user.click(await screen.findByTestId("sign-out-clear-device"));

    const warning = await screen.findByTestId("clear-device-unsynced");
    expect(warning.textContent).toContain("3 changes");
  });

  it("keeps the clear unconfirmable until the unsynced count is known", async () => {
    const user = userEvent.setup();
    let answer: (count: number) => void = () => undefined;
    deviceData.count.mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          answer = resolve;
        }),
    );
    renderScreen();

    await user.click(await screen.findByTestId("sign-out-clear-device"));
    const confirm = (await screen.findByTestId(
      "confirm-clear-device",
    )) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await user.click(confirm);
    expect(sent.some((request) => request.url === "/api/auth/logout")).toBe(false);

    answer(0);
    await waitFor(() => expect(confirm.disabled).toBe(false));
    // A count of zero warns about nothing.
    expect(screen.queryByTestId("clear-device-unsynced")).toBeNull();
    expect(screen.queryByTestId("clear-device-unchecked")).toBeNull();
  });

  it("says it could not check when the count never arrives, and lets the person erase", async () => {
    deviceData.count.mockImplementation(() => new Promise<number>(() => undefined));
    renderScreen();
    const row = await screen.findByTestId("sign-out-clear-device");

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      act(() => {
        fireEvent.click(row);
      });
      const confirm = screen.getByTestId("confirm-clear-device") as HTMLButtonElement;
      expect(confirm.disabled).toBe(true);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });

      expect(screen.getByTestId("clear-device-unchecked").textContent).toContain(
        "could not check",
      );
      expect(confirm.disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says it could not check, rather than nothing to lose, when the count fails", async () => {
    const user = userEvent.setup();
    allowDocumentReplacement();
    deviceData.count.mockRejectedValue(new Error("storage refused"));
    renderScreen(false);

    await user.click(await screen.findByTestId("sign-out-clear-device"));

    const unchecked = await screen.findByTestId("clear-device-unchecked");
    expect(unchecked.textContent).toContain("could not check");
    expect(screen.queryByTestId("clear-device-unsynced")).toBeNull();

    // Still the person's call: an unreadable count does not trap them signed in.
    const confirm = screen.getByTestId("confirm-clear-device") as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    answerSession({ kind: "session", user: null });
    await user.click(confirm);

    await waitFor(() => expect(documentReplacements()).toEqual(["/login"]));
    expect(deviceData.remove).toHaveBeenCalledWith("user-sam");
  });

  it("signs out and removes this account's device data once confirmed", async () => {
    const user = userEvent.setup();
    allowDocumentReplacement();
    renderScreen(false);

    await user.click(await screen.findByTestId("sign-out-clear-device"));
    answerSession({ kind: "session", user: null });
    const confirm = (await screen.findByTestId(
      "confirm-clear-device",
    )) as HTMLButtonElement;
    await waitFor(() => expect(confirm.disabled).toBe(false));
    await user.click(confirm);

    await waitFor(() => expect(documentReplacements()).toEqual(["/login"]));
    expect(sent.some((request) => request.url === "/api/auth/logout")).toBe(true);
    expect(deviceData.remove).toHaveBeenCalledWith("user-sam");
  });

  it("tells the login screen when the device data could not be removed", async () => {
    const user = userEvent.setup();
    allowDocumentReplacement();
    deviceData.remove.mockRejectedValue(new Error("storage refused"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    renderScreen(false);

    await user.click(await screen.findByTestId("sign-out-clear-device"));
    answerSession({ kind: "session", user: null });
    const confirm = (await screen.findByTestId(
      "confirm-clear-device",
    )) as HTMLButtonElement;
    await waitFor(() => expect(confirm.disabled).toBe(false));
    await user.click(confirm);

    await waitFor(() =>
      expect(documentReplacements()).toEqual(["/login?device-clear=failed"]),
    );
    warn.mockRestore();
  });
});
