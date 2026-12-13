import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  enterCoachRoute,
  getCoachPanel,
  leaveCoachRoute,
  minimizeCoach,
  openCoach,
  resetCoachPanel,
  useCoachPanel,
} from "@/features/coach/coach-panel-store";

/**
 * What a reload of this tab restores, and for whom.
 *
 * The open panel is remembered per tab so a reload does not minimize it, but a
 * tab outlives its accounts: sign out of A, sign in as B, reload, and the
 * remembered state is A's. It is kept for the account that left it and handed
 * back only to that account.
 */

const STORAGE_KEY = "cyclefit.coach-panel";

function setCookie(owner: string | null): void {
  document.cookie =
    owner === null
      ? "cyclefit_user=; max-age=0; path=/"
      : `cyclefit_user=${owner}; path=/`;
}

function PanelProbe() {
  const { open } = useCoachPanel();
  return <p data-testid="panel">{open ? "open" : "minimized"}</p>;
}

beforeEach(() => {
  resetCoachPanel();
});

afterEach(() => {
  setCookie(null);
  resetCoachPanel();
});

describe("the coach panel's per-tab memory", () => {
  it("remembers an open panel for the account that opened it", () => {
    setCookie("user-a");
    act(() => {
      openCoach();
    });
    expect(sessionStorage.getItem(STORAGE_KEY)).toBe("user-a");

    act(() => {
      minimizeCoach();
    });
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("reopens after a reload for the same account", () => {
    sessionStorage.setItem(STORAGE_KEY, "user-a");
    setCookie("user-a");

    render(<PanelProbe />);

    expect(screen.getByTestId("panel").textContent).toBe("open");
  });

  it("stays minimized for a different account in the same tab", () => {
    sessionStorage.setItem(STORAGE_KEY, "user-a");
    setCookie("user-b");

    render(<PanelProbe />);

    expect(screen.getByTestId("panel").textContent).toBe("minimized");
    expect(getCoachPanel().open).toBe(false);
  });

  it("stays minimized with nobody signed in", () => {
    sessionStorage.setItem(STORAGE_KEY, "user-a");
    render(<PanelProbe />);
    expect(screen.getByTestId("panel").textContent).toBe("minimized");
  });

  it("does not trust a value written before it named its account", () => {
    sessionStorage.setItem(STORAGE_KEY, "open");
    setCookie("user-a");

    render(<PanelProbe />);

    expect(screen.getByTestId("panel").textContent).toBe("minimized");
  });
});

describe("expanding to the full page", () => {
  const route = { userId: "user-a", coachName: "Kai", aiEnabled: true };

  it("closes the panel and forgets it was open, so leaving the page shows the bubble", () => {
    setCookie("user-a");
    act(() => {
      openCoach("cycle-1");
    });
    expect(sessionStorage.getItem(STORAGE_KEY)).toBe("user-a");

    act(() => {
      enterCoachRoute(route);
    });
    expect(getCoachPanel().open).toBe(false);
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
    // What the conversation was about is kept: it is the same conversation.
    expect(getCoachPanel().cycleId).toBe("cycle-1");

    act(() => {
      leaveCoachRoute();
    });
    expect(getCoachPanel().open).toBe(false);
  });

  it("does not reopen on a full load after the page was visited", () => {
    setCookie("user-a");
    act(() => {
      openCoach();
      enterCoachRoute(route);
      leaveCoachRoute();
    });

    // A reload starts from storage alone.
    resetCoachPanelKeepingStorage();
    render(<PanelProbe />);

    expect(screen.getByTestId("panel").textContent).toBe("minimized");
  });
});

/** A fresh module state with whatever the tab's storage holds now. */
function resetCoachPanelKeepingStorage(): void {
  const stored = sessionStorage.getItem(STORAGE_KEY);
  resetCoachPanel();
  if (stored !== null) sessionStorage.setItem(STORAGE_KEY, stored);
}
