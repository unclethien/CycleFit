import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ReauthenticationPrompt } from "@/features/offline/reauthentication-prompt";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import type { SyncEngine } from "@/lib/offline/sync-engine";
import {
  accountWrapper,
  answerSession,
  resetTestAccount,
  testAccountCoordinator,
} from "../fixtures/account-provider";

/**
 * On the logger the sign-in form must not sit above the sets: it is a one-line
 * banner there, and the same form opens in a sheet. Everywhere else the form is
 * on the page, which tests/dom/reauthentication-prompt.test.tsx covers.
 */

const route = vi.hoisted(() => ({ pathname: "/workout" }));
vi.mock("next/navigation", () => ({
  usePathname: () => route.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

const ceremony = vi.hoisted(() => ({
  authenticate: vi.fn<() => Promise<boolean>>(),
  error: null as string | null,
  pending: false,
}));
vi.mock("@/features/auth/use-passkey-ceremony", () => ({
  usePasskeyCeremony: () => ({ ...ceremony, register: vi.fn() }),
}));

const OWNER_ID = "01936b3c-0000-7000-8000-0000000000d1";

async function renderPrompt(pendingCount = 2) {
  answerSession({ kind: "session", user: null });
  const engine = {
    markReauthenticated: vi.fn(() =>
      Promise.resolve({
        sent: 1,
        reauthRequired: false,
        failedGroups: [],
        retryGroups: [],
      }),
    ),
  } as unknown as SyncEngine;

  const tree = (required: boolean, count = pendingCount) => (
    <>
      <ReauthenticationPrompt
        queueOwnerId={OWNER_ID}
        engine={engine}
        required={required}
        pendingCount={count}
        onIdentityMismatch={vi.fn()}
        onIdentityConfirmed={vi.fn()}
      />
      <Sheets />
    </>
  );
  const view = render(tree(true), { wrapper: accountWrapper(OWNER_ID) });
  await waitFor(() =>
    expect(testAccountCoordinator().getState().status).toBe("offline"),
  );
  return { view, tree };
}

beforeEach(() => {
  route.pathname = "/workout";
  ceremony.authenticate.mockReset();
  ceremony.error = null;
  ceremony.pending = false;
  resetUi();
});

afterEach(() => {
  resetTestAccount();
  vi.unstubAllGlobals();
});

describe("sign-in to sync on the logger", () => {
  it("is a one-line banner with the count, and no form on the page", async () => {
    await renderPrompt(2);

    const banner = screen.getByTestId("reauthentication-banner");
    expect(banner.textContent).toContain("2 changes are safe on this device");
    // It turns up mid-workout, so it is announced rather than only drawn.
    expect(banner.getAttribute("role")).toBe("status");
    expect(screen.queryByTestId("reauthentication-prompt")).toBeNull();
    expect(screen.queryByTestId("reauth-password-input")).toBeNull();
  });

  it("opens the same form in a sheet, with the count it was opened with", async () => {
    const user = userEvent.setup();
    await renderPrompt(2);

    await user.click(screen.getByTestId("reauthentication-open"));

    const dialog = await screen.findByRole("dialog", {
      name: "Sign in to sync changes",
    });
    expect(within(dialog).getByTestId("reauthentication-prompt")).toBeDefined();
    expect(within(dialog).getByTestId("reauth-password-input")).toBeDefined();
    expect(within(dialog).getByTestId("reauthenticate-sync")).toBeDefined();
    expect(dialog.textContent).toContain("2 changes are safe on this device");
  });

  it("opens one sheet however fast the button is tapped", async () => {
    await renderPrompt(2);

    const open = screen.getByTestId("reauthentication-open");
    fireEvent.click(open);
    fireEvent.click(open);

    expect(await screen.findAllByRole("dialog")).toHaveLength(1);
  });

  it("keeps the sheet's count in step with the queue while it is open", async () => {
    const user = userEvent.setup();
    const { view, tree } = await renderPrompt(2);
    await user.click(screen.getByTestId("reauthentication-open"));
    const dialog = await screen.findByRole("dialog");

    view.rerender(tree(true, 1));

    await waitFor(() =>
      expect(dialog.textContent).toContain("1 change is safe on this device"),
    );
  });

  it("takes the banner and its sheet away once the queue is released", async () => {
    const user = userEvent.setup();
    const { view, tree } = await renderPrompt();
    await user.click(screen.getByTestId("reauthentication-open"));
    await screen.findByRole("dialog");

    view.rerender(tree(false));

    expect(screen.queryByTestId("reauthentication-banner")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("will not close the sheet while a sign-in is under way", async () => {
    const user = userEvent.setup();
    ceremony.pending = true;
    await renderPrompt();
    await user.click(screen.getByTestId("reauthentication-open"));
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByTestId("sheet-backdrop"));
    await user.keyboard("{Escape}");

    expect(screen.getByRole("dialog")).toBeDefined();
  });

  it("closes the sheet when the person leaves the logger for another screen", async () => {
    const user = userEvent.setup();
    const { view, tree } = await renderPrompt();
    await user.click(screen.getByTestId("reauthentication-open"));
    await screen.findByRole("dialog");

    route.pathname = "/today";
    view.rerender(tree(true));

    // The full form is on the page there, as it always was.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("reauthentication-prompt")).toBeDefined();
    expect(screen.queryByTestId("reauthentication-banner")).toBeNull();
  });
});
