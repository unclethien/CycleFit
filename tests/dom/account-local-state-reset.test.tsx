import { act, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Providers } from "@/app/providers";
import {
  AccountProvider,
  useAccountCoordinator,
} from "@/features/auth/account-provider";
import { AccountLocalStateReset } from "@/features/auth/account-local-state-reset";
import {
  enterCoachRoute,
  getCoachPanel,
  openCoach,
  resetCoachPanel,
  setCoachProposalPending,
} from "@/features/coach/coach-panel-store";
import { getUiState, openSheet, resetUi, toast } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { applyAppearance } from "@/features/ui/theme";
import { Toast } from "@/features/ui/toast";
import {
  ONBOARDING_DRAFT_KEY,
  writeOnboardingDraft,
} from "@/lib/onboarding/draft-storage";

/**
 * The module stores outside React — the sheet stack, the toast line, the coach
 * panel and the painted theme — against the real account provider.
 *
 * The provider remounts every screen when the account scope changes, but these
 * stores are not screens: a sheet holds a closure its opener rendered, the
 * toast a line some continuation wrote, the coach panel a cycle and a route
 * that belong to one account, and the page's colours the last account's
 * choice. Only the network, the pathname and the document reload are stood in
 * for.
 */

type SessionUser = {
  id: string;
  username: string;
  displayName: string;
  isAdmin: boolean;
};

const A: SessionUser = {
  id: "user-a",
  username: "a",
  displayName: "A",
  isAdmin: false,
};
const B: SessionUser = {
  id: "user-b",
  username: "b",
  displayName: "B",
  isAdmin: false,
};

vi.mock("next/navigation", () => ({
  usePathname: () => "/today",
}));

let sessionRequests: Array<(answer: Response) => void>;

function json(body: unknown): Response {
  return { ok: true, status: 200, json: () => Promise.resolve(body) } as Response;
}

function setCookie(owner: string | null): void {
  document.cookie =
    owner === null
      ? "cyclefit_user=; max-age=0; path=/"
      : `cyclefit_user=${owner}; path=/`;
}

async function answerSession(user: SessionUser | null): Promise<void> {
  const next = sessionRequests.shift();
  if (next === undefined) throw new Error("No session request is waiting.");
  await act(async () => {
    next(json({ user }));
    await Promise.resolve();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

let coordinator: ReturnType<typeof useAccountCoordinator> | null = null;

function CoordinatorHandle() {
  const handle = useAccountCoordinator();
  useEffect(() => {
    coordinator = handle;
  }, [handle]);
  return null;
}

/** The signed-in chrome that reads the stores: the sheet stack and the toast. */
function Chrome() {
  return (
    <>
      <CoordinatorHandle />
      <p data-testid="screen">signed-in screen</p>
      <Sheets />
      <Toast />
    </>
  );
}

function painted(): string {
  const root = document.documentElement;
  return `${root.dataset.theme ?? "unset"}/${root.dataset.accent ?? "unset"}`;
}

beforeEach(() => {
  sessionRequests = [];
  coordinator = null;
  resetUi();
  resetCoachPanel();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.accent;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/auth/session") {
        return new Promise<Response>((resolve) => {
          sessionRequests.push(resolve);
        });
      }
      return Promise.reject(new Error(`Unexpected request ${url}`));
    }),
  );
});

afterEach(() => {
  setCookie(null);
  vi.unstubAllGlobals();
});

describe("account-local state across an owner change", () => {
  it("closes the departing owner's sheets and clears its toast the moment it starts to leave", async () => {
    setCookie("user-a");
    render(
      <Providers>
        <Chrome />
      </Providers>,
    );
    await answerSession(A);

    let sheetRenders = 0;
    act(() => {
      openSheet(() => {
        sheetRenders += 1;
        return <p data-testid="a-sheet">A&apos;s sheet</p>;
      });
      toast("A's line");
    });
    expect(screen.getByTestId("a-sheet")).toBeDefined();
    expect(screen.getByTestId("toast").textContent).toBe("A's line");

    act(() => {
      coordinator!.begin({ destination: "/login" });
    });

    expect(getUiState().sheets).toEqual([]);
    expect(getUiState().toastMessage).toBe("");

    // The transition failed and A comes back in a fresh epoch. The screens are
    // new; nothing the old ones opened comes back with them.
    const rendersBefore = sheetRenders;
    const retry = coordinator!.verify();
    await answerSession(A);
    await act(async () => {
      await retry;
    });

    expect(screen.getByTestId("screen")).toBeDefined();
    expect(screen.queryByTestId("a-sheet")).toBeNull();
    expect(screen.getByTestId("toast").textContent).toBe("");
    expect(sheetRenders).toBe(rendersBefore);
  });

  it("drops what a late continuation raised mid-change before the next scope renders", async () => {
    setCookie("user-a");
    render(
      <Providers>
        <Chrome />
      </Providers>,
    );
    await answerSession(A);

    act(() => {
      coordinator!.begin({ destination: "/login" });
    });
    expect(screen.queryByTestId("screen")).toBeNull();

    // Work the departing screens started resolves now, while the provider is
    // blocked, and reaches for the shared UI.
    let lateRenders = 0;
    act(() => {
      openSheet(() => {
        lateRenders += 1;
        return <p data-testid="late-sheet">A&apos;s late sheet</p>;
      });
      toast("A's late line");
    });

    // The transition settles back on A without replacing the document: the
    // screens are new, and what the old ones' work raised is not theirs.
    const retry = coordinator!.verify();
    await answerSession(A);
    await act(async () => {
      await retry;
    });

    expect(screen.getByTestId("screen")).toBeDefined();
    expect(getUiState().sheets).toEqual([]);
    expect(getUiState().toastMessage).toBe("");
    expect(screen.queryByTestId("late-sheet")).toBeNull();
    expect(lateRenders).toBe(0);
  });

  it("closes the coach panel, forgets its cycle, route and stored state", async () => {
    setCookie("user-a");
    render(
      <Providers>
        <Chrome />
      </Providers>,
    );
    await answerSession(A);

    act(() => {
      // The route first: arriving on it closes the panel, so it is opened after.
      enterCoachRoute({ userId: "user-a", coachName: "Kai", aiEnabled: true });
      openCoach("cycle-a");
      setCoachProposalPending(true);
    });
    expect(getCoachPanel().open).toBe(true);
    expect(sessionStorage.getItem("cyclefit.coach-panel")).not.toBeNull();

    act(() => {
      coordinator!.begin({ destination: "/login" });
    });

    expect(getCoachPanel()).toEqual({
      open: false,
      cycleId: null,
      pendingProposal: false,
      route: null,
    });
    expect(sessionStorage.getItem("cyclefit.coach-panel")).toBeNull();
  });

  it("paints the next owner's own appearance, never the departing one's", async () => {
    const reload = vi.fn();
    // What the pre-paint script left on screen for A, from A's mirror.
    applyAppearance({ theme: "light", accent: "sky" }, { mirrorFor: "user-a" });
    setCookie("user-a");
    render(
      <AccountProvider deps={{ reload }}>
        <AccountLocalStateReset />
        <Chrome />
      </AccountProvider>,
    );
    await answerSession(A);
    expect(painted()).toBe("light/sky");

    act(() => {
      coordinator!.begin({ destination: "/today" });
    });
    // Nobody's page: the defaults, as the pre-paint script gives a signed-out one.
    expect(painted()).toBe("dark/lime");

    setCookie("user-b");
    const settle = coordinator!.verify();
    await answerSession(B);
    await act(async () => {
      await settle;
    });

    // B has no mirror on this device, so B sees the defaults until B's own
    // profile is read — not A's light theme.
    expect(painted()).toBe("dark/lime");
    expect(reload).toHaveBeenCalledOnce();
  });

  it("gives the same owner its own appearance back after a transition that failed", async () => {
    applyAppearance({ theme: "light", accent: "sky" }, { mirrorFor: "user-a" });
    setCookie("user-a");
    render(
      <Providers>
        <Chrome />
      </Providers>,
    );
    await answerSession(A);

    act(() => {
      coordinator!.begin({ destination: "/login" });
    });
    expect(painted()).toBe("dark/lime");

    const retry = coordinator!.verify();
    await answerSession(A);
    await act(async () => {
      await retry;
    });

    expect(painted()).toBe("light/sky");
  });

  it("paints a returning account's own mirror when it signs in from a public page", async () => {
    // B used this device before; the sign-in page itself is nobody's.
    applyAppearance({ theme: "light", accent: "sky" }, { mirrorFor: "user-b" });
    applyAppearance({ theme: "dark", accent: "lime" });
    render(
      <Providers>
        <Chrome />
      </Providers>,
    );
    await answerSession(null);

    act(() => {
      coordinator!.begin();
    });
    setCookie("user-b");
    const signIn = coordinator!.verify();
    await answerSession(B);
    await act(async () => {
      await signIn;
    });

    expect(coordinator!.getState().ownerId).toBe("user-b");
    expect(painted()).toBe("light/sky");
  });

  it("changes nothing for the first owner a document opens with", async () => {
    setCookie("user-a");
    render(
      <Providers>
        <Chrome />
      </Providers>,
    );
    act(() => {
      openCoach("cycle-a");
      toast("Saved");
    });

    // The cold start's cookie owner confirmed: the same account, nothing to reset.
    await answerSession(A);

    expect(getCoachPanel().open).toBe(true);
    expect(getCoachPanel().cycleId).toBe("cycle-a");
    expect(getUiState().toastMessage).toBe("Saved");
  });

  it("clears the stored onboarding draft when the account owner changes", async () => {
    setCookie("user-a");
    writeOnboardingDraft(
      { step: 2, basis: "saved", values: { primaryGoal: "Ann's draft goal" } },
      "user-a",
    );
    expect(window.sessionStorage.getItem(ONBOARDING_DRAFT_KEY)).not.toBeNull();

    render(
      <Providers>
        <Chrome />
      </Providers>,
    );
    await answerSession(A);

    act(() => {
      coordinator!.begin();
    });
    setCookie("user-b");
    const switchAccount = coordinator!.verify();
    await answerSession(B);
    await act(async () => {
      await switchAccount;
    });

    expect(window.sessionStorage.getItem(ONBOARDING_DRAFT_KEY)).toBeNull();
  });
});
