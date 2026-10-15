import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useTodayPush } from "@/features/today/push-triggers";
import { topicMirrorStorageKey, topicRemembered } from "@/lib/push/client";

import { bindFakeAccount, type FakeAccount } from "../fixtures/fake-account";

let account: FakeAccount | null = null;

/** Mounts the hook the status row owns, with nothing of its own on screen. */
function TodayPushTriggers() {
  useTodayPush();
  return null;
}
let sent: string[] = [];

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  localStorage.clear();
  sent = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      sent.push(url);
      if (url === "/api/settings/notifications") {
        return Promise.resolve(
          json({
            preferences: {
              topics: {
                rest_complete: true,
                workout_reminder: false,
                cycle_ending: false,
                ai_plan_ready: false,
                inspiration_analyzed: false,
              },
            },
          }),
        );
      }
      return Promise.resolve(json({ checked: true }));
    }),
  );
});

afterEach(() => {
  account?.unbind();
  account = null;
  vi.unstubAllGlobals();
});

describe("Today's push trigger check", () => {
  it("reads an account's preferences once when this browser has no mirror of them", async () => {
    // Someone who enabled push under a build that kept one unscoped mirror.
    account = bindFakeAccount("owner-a");
    render(<TodayPushTriggers />);

    await waitFor(() => {
      expect(sent).toEqual(["/api/settings/notifications", "/api/push/today"]);
    });
    // The workout screen can now answer offline, as it did before.
    expect(topicRemembered("rest_complete")).toBe(true);
  });

  it("asks nothing of an account whose mirror says nothing is on", async () => {
    account = bindFakeAccount("owner-a");
    localStorage.setItem(topicMirrorStorageKey("owner-a"), "");
    render(<TodayPushTriggers />);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toEqual([]);
  });

  it("checks the triggers without rereading a mirror it already has", async () => {
    account = bindFakeAccount("owner-a");
    localStorage.setItem(topicMirrorStorageKey("owner-a"), "cycle_ending");
    render(<TodayPushTriggers />);

    await waitFor(() => {
      expect(sent).toEqual(["/api/push/today"]);
    });
  });

  it("asks nothing while nobody is signed in", async () => {
    account = bindFakeAccount(null);
    render(<TodayPushTriggers />);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toEqual([]);
  });
});
