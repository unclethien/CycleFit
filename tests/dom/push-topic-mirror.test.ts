import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  anyTopicRemembered,
  fetchNotificationPreferences,
  rememberTopics,
  TOPIC_MIRROR_STORAGE_KEY,
  topicMirrorStorageKey,
  topicRemembered,
} from "@/lib/push/client";
import type { TopicSwitches } from "@/lib/push/contract";

import { bindFakeAccount, type FakeAccount } from "../fixtures/fake-account";

const REST_ONLY: TopicSwitches = {
  rest_complete: true,
  workout_reminder: false,
  cycle_ending: false,
  ai_plan_ready: false,
  inspiration_analyzed: false,
};

let account: FakeAccount | null = null;

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  account?.unbind();
  account = null;
  vi.unstubAllGlobals();
});

describe("the push topic mirror", () => {
  it("keeps one account's topics away from the next", () => {
    account = bindFakeAccount("owner-a");
    rememberTopics(REST_ONLY);
    expect(topicRemembered("rest_complete")).toBe(true);

    account.switchTo("owner-b");

    expect(topicRemembered("rest_complete")).toBe(false);
    expect(anyTopicRemembered()).toBe(false);

    account.switchTo("owner-a");
    expect(topicRemembered("rest_complete")).toBe(true);
  });

  it("remembers nothing, and answers nothing, while nobody is signed in", () => {
    account = bindFakeAccount(null);
    rememberTopics(REST_ONLY);

    expect(anyTopicRemembered()).toBe(false);
    expect(localStorage.length).toBe(0);
  });

  it("trusts no mirror written before it named its owner", () => {
    localStorage.setItem(TOPIC_MIRROR_STORAGE_KEY, "rest_complete");
    account = bindFakeAccount("owner-b");

    expect(topicRemembered("rest_complete")).toBe(false);

    rememberTopics(REST_ONLY);
    expect(localStorage.getItem(TOPIC_MIRROR_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(topicMirrorStorageKey("owner-b"))).toBe(
      "rest_complete",
    );
  });

  it("files a late preferences answer under nobody once the account moved on", async () => {
    account = bindFakeAccount("owner-a");
    let answer!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))),
    );

    const read = fetchNotificationPreferences();
    account.switchTo("owner-b");
    answer(
      new Response(JSON.stringify({ preferences: { topics: REST_ONLY } }), {
        status: 200,
      }),
    );

    await expect(read).rejects.toThrow();
    expect(localStorage.getItem(topicMirrorStorageKey("owner-a"))).toBeNull();
    expect(localStorage.getItem(topicMirrorStorageKey("owner-b"))).toBeNull();
  });
});
