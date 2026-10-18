import { afterEach, describe, expect, it, vi } from "vitest";

import { StaleAccountError } from "@/lib/auth/active-account";
import {
  ACCOUNT_MISMATCH_REASON,
  EXPECTED_OWNER_HEADER,
} from "@/lib/auth/expected-owner";
import { createCoachThread, CoachError } from "@/lib/coach/coach-client";
import { awaitWrittenCycle } from "@/lib/cycles/await-written-cycle";
import { deleteWorkoutImportRun, getWorkoutImport } from "@/lib/imports/client";
import { listInspirations } from "@/lib/inspiration/client";
import { QUEUE_OWNER_HEADER } from "@/lib/offline/queue-owner";
import {
  AccountMismatchError,
  isAccountBoundUrl,
  isStaleAccountError,
} from "@/lib/query/account-fetch";
import { HttpError } from "@/lib/query/client";
import { fetchJson } from "@/lib/query/fetch-json";

import { bindFakeAccount, type FakeAccount } from "../fixtures/fake-account";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mismatch(): Response {
  return json(
    {
      error: {
        code: "forbidden",
        message: "Forbidden",
        details: { reason: ACCOUNT_MISMATCH_REASON },
      },
    },
    403,
  );
}

/** The headers of the nth request, however the caller spelled them. */
function sentHeaders(mock: ReturnType<typeof vi.fn>, call = 0): Headers {
  const init = mock.mock.calls[call]?.[1] as RequestInit | undefined;
  return new Headers(init?.headers);
}

let account: FakeAccount | null = null;

afterEach(() => {
  account?.unbind();
  account = null;
  vi.unstubAllGlobals();
});

describe("which requests are account-bound", () => {
  it("binds the app's own private endpoints", () => {
    expect(isAccountBoundUrl("/api/settings/preferences")).toBe(true);
    expect(isAccountBoundUrl("/api/cycles/abc/changes/preview?x=1")).toBe(true);
    expect(isAccountBoundUrl("/api/coach/threads")).toBe(true);
  });

  it("leaves public endpoints and other origins alone", () => {
    for (const url of [
      "/api/auth/session",
      "/api/auth/registration-mode",
      "/api/auth/webauthn/options",
      "/api/health",
      "/api/health?deep=1",
      "https://example.com/api/settings/preferences",
      "//example.com/api/settings/preferences",
      "/media/abc.jpg",
    ]) {
      expect(isAccountBoundUrl(url)).toBe(false);
    }
  });
});

describe("fetchJson for an account", () => {
  it("names the signed-in owner on a private request", async () => {
    account = bindFakeAccount("owner-a");
    const send = vi.fn().mockResolvedValue(json({ ok: true }));
    vi.stubGlobal("fetch", send);

    await fetchJson("/api/settings/preferences", {
      method: "PUT",
      headers: { "x-extra": "kept" },
    });

    const headers = sentHeaders(send);
    expect(headers.get(EXPECTED_OWNER_HEADER)).toBe("owner-a");
    expect(headers.get("x-extra")).toBe("kept");
    expect(headers.get("content-type")).toBe("application/json");
  });

  it("names nobody on a public endpoint, or when nobody is signed in", async () => {
    account = bindFakeAccount("owner-a");
    const send = vi
      .fn()
      .mockImplementation(() => Promise.resolve(json({ user: null })));
    vi.stubGlobal("fetch", send);

    await fetchJson("/api/auth/session");
    await fetchJson("/api/health");
    account.switchTo(null);
    await fetchJson("/api/settings/preferences");

    for (const call of [0, 1, 2]) {
      expect(sentHeaders(send, call).has(EXPECTED_OWNER_HEADER)).toBe(false);
    }
  });

  it("refuses a private request while an account transition is under way", async () => {
    account = bindFakeAccount("owner-a");
    const send = vi.fn().mockResolvedValue(json({ ok: true }));
    vi.stubGlobal("fetch", send);
    account.block();

    // Sent now it could name nobody, and whichever session the server holds
    // when it lands would answer it.
    await expect(fetchJson("/api/settings/preferences")).rejects.toBeInstanceOf(
      StaleAccountError,
    );
    await expect(listInspirations()).rejects.toBeInstanceOf(StaleAccountError);
    expect(send).not.toHaveBeenCalled();
  });

  it("still sends public and queue requests while a transition is under way", async () => {
    account = bindFakeAccount("owner-a");
    const send = vi.fn().mockImplementation(() => Promise.resolve(json({ ok: true })));
    vi.stubGlobal("fetch", send);
    account.block();

    await fetchJson("/api/auth/session");
    await fetchJson("/api/workouts/snapshot", {
      headers: { [QUEUE_OWNER_HEADER]: "owner-a" },
    });

    expect(send).toHaveBeenCalledTimes(2);
    expect(sentHeaders(send, 0).has(EXPECTED_OWNER_HEADER)).toBe(false);
    expect(sentHeaders(send, 1).has(EXPECTED_OWNER_HEADER)).toBe(false);
  });

  it("sends a private request unchanged while nobody is signed in", async () => {
    account = bindFakeAccount(null);
    const send = vi.fn().mockResolvedValue(json({ ok: true }));
    vi.stubGlobal("fetch", send);

    await expect(fetchJson("/api/settings/preferences")).resolves.toEqual({ ok: true });

    expect(send).toHaveBeenCalledTimes(1);
    expect(sentHeaders(send).has(EXPECTED_OWNER_HEADER)).toBe(false);
  });

  it("leaves a queue delivery exactly as its owner header says", async () => {
    account = bindFakeAccount("owner-a");
    const send = vi.fn().mockResolvedValue(json({ ok: true }));
    vi.stubGlobal("fetch", send);

    const answered = fetchJson("/api/workouts/ops", {
      method: "POST",
      headers: { [QUEUE_OWNER_HEADER]: "owner-a" },
    });
    account.switchTo("owner-b");

    // The queue's owner header is its binding; the account moving on does not
    // turn a delivered operation into a failed one.
    await expect(answered).resolves.toEqual({ ok: true });
    expect(sentHeaders(send).has(EXPECTED_OWNER_HEADER)).toBe(false);
    expect(sentHeaders(send).get(QUEUE_OWNER_HEADER)).toBe("owner-a");
  });

  it("abandons a response that arrives after the account changed", async () => {
    account = bindFakeAccount("owner-a");
    let answer!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))),
    );

    const answered = fetchJson("/api/stats/records");
    account.switchTo("owner-b");
    answer(json({ records: ["a's record"] }));

    const error = await answered.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(StaleAccountError);
    expect(isStaleAccountError(error)).toBe(true);
  });

  it("abandons a failure that arrives after the account changed", async () => {
    account = bindFakeAccount("owner-a");
    let fail!: (error: Error) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((_resolve, reject) => (fail = reject))),
    );

    const answered = fetchJson("/api/cycles");
    account.switchTo("owner-b");
    fail(new TypeError("Failed to fetch"));

    await expect(answered).rejects.toBeInstanceOf(StaleAccountError);
  });

  it("asks the account again when the server holds someone else's session", async () => {
    account = bindFakeAccount("owner-a");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(mismatch()));

    const error = await fetchJson("/api/settings/preferences").catch(
      (caught: unknown) => caught,
    );

    expect(account.recheck).toHaveBeenCalledTimes(1);
    expect(error).toBeInstanceOf(AccountMismatchError);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(403);
    expect(isStaleAccountError(error)).toBe(false);
  });

  it("treats any other 403 as the refusal it is", async () => {
    account = bindFakeAccount("owner-a");
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          json({ error: { code: "forbidden", message: "Admins only" } }, 403),
        ),
    );

    const error = await fetchJson("/api/settings/invites").catch(
      (caught: unknown) => caught,
    );

    expect(account.recheck).not.toHaveBeenCalled();
    expect(error).not.toBeInstanceOf(AccountMismatchError);
    expect((error as HttpError).message).toBe("Admins only");
  });
});

describe("the feature clients", () => {
  it("coach: names the owner and keeps its own refusal shape", async () => {
    account = bindFakeAccount("owner-a");
    const send = vi
      .fn()
      .mockResolvedValue(
        json({ error: { message: "Off", details: { reason: "ai_disabled" } } }, 503),
      );
    vi.stubGlobal("fetch", send);

    const error = await createCoachThread().catch((caught: unknown) => caught);

    expect(sentHeaders(send).get(EXPECTED_OWNER_HEADER)).toBe("owner-a");
    expect(error).toBeInstanceOf(CoachError);
    expect((error as CoachError).reason).toBe("ai_disabled");
  });

  it("coach: an account mismatch is reported rather than read as the coach's refusal", async () => {
    account = bindFakeAccount("owner-a");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(mismatch()));

    await expect(createCoachThread()).rejects.toBeInstanceOf(AccountMismatchError);
    expect(account.recheck).toHaveBeenCalledTimes(1);
  });

  it("imports: a late answer for the departed account is abandoned", async () => {
    account = bindFakeAccount("owner-a");
    let answer!: (response: Response) => void;
    const send = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)));
    vi.stubGlobal("fetch", send);

    const read = getWorkoutImport("run-1");
    account.switchTo("owner-b");
    answer(json({ run: {} }));

    await expect(read).rejects.toBeInstanceOf(StaleAccountError);
    expect(sentHeaders(send).get(EXPECTED_OWNER_HEADER)).toBe("owner-a");
  });

  it("imports: a delete names the owner too", async () => {
    account = bindFakeAccount("owner-a");
    const send = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", send);

    await deleteWorkoutImportRun("run-1");

    expect(sentHeaders(send).get(EXPECTED_OWNER_HEADER)).toBe("owner-a");
  });

  it("imports: a delete carries the counts its confirmation showed", async () => {
    account = bindFakeAccount("owner-a");
    const send = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal("fetch", send);

    await deleteWorkoutImportRun("run-1", { workouts: 2, sets: 5 });
    await deleteWorkoutImportRun("run-1");

    const sent = send.mock.calls.map((call) => {
      const init = (call as unknown[])[1] as RequestInit;
      return { method: init.method, body: init.body };
    });
    expect(sent).toEqual([
      {
        method: "DELETE",
        body: JSON.stringify({ expected: { workouts: 2, sets: 5 } }),
      },
      { method: "DELETE", body: "{}" },
    ]);
  });

  it("inspiration: a late list for the departed account is abandoned", async () => {
    account = bindFakeAccount("owner-a");
    let answer!: (response: Response) => void;
    const send = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)));
    vi.stubGlobal("fetch", send);

    const read = listInspirations();
    account.switchTo("owner-b");
    answer(json({ inspirations: [] }));

    await expect(read).rejects.toBeInstanceOf(StaleAccountError);
    expect(sentHeaders(send).get(EXPECTED_OWNER_HEADER)).toBe("owner-a");
  });
});

describe("waiting for a written cycle", () => {
  it("stops reading once the account changes during the wait", async () => {
    account = bindFakeAccount("owner-a");
    const reads = vi
      .fn()
      .mockImplementation(() => Promise.resolve(json({ cycles: [] })));
    vi.stubGlobal("fetch", reads);

    const waiting = awaitWrittenCycle({ attempts: 50, intervalMs: 20 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    // B's list would name B's cycle, and the screen would route A's flow to it.
    account.switchTo("owner-b");
    reads.mockImplementation(() =>
      Promise.resolve(json({ cycles: [{ id: "b-cycle" }] })),
    );

    await expect(waiting).rejects.toBeInstanceOf(StaleAccountError);
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it("does not count an abandoned read as a failed attempt to retry", async () => {
    account = bindFakeAccount("owner-a");
    let answer!: (response: Response) => void;
    const reads = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)));
    vi.stubGlobal("fetch", reads);

    const waiting = awaitWrittenCycle({ attempts: 5, intervalMs: 0 });
    account.switchTo("owner-b");
    answer(json({ cycles: [] }));

    await expect(waiting).rejects.toBeInstanceOf(StaleAccountError);
    expect(reads).toHaveBeenCalledTimes(1);
  });
});

describe("what a refusal carries", () => {
  it("keeps the server's error code beside the message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json(
          { error: { code: "repeat_not_confirmed", message: "Already done." } },
          409,
        ),
      ),
    );

    const failure = await fetchJson("/api/workouts/ops").catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(HttpError);
    expect(failure).toMatchObject({
      status: 409,
      message: "Already done.",
      code: "repeat_not_confirmed",
    });
  });

  it("has no code when the body is not the server's error shape", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>bad gateway</html>", { status: 502 })),
    );

    const failure = await fetchJson("/api/workouts/ops").catch(
      (error: unknown) => error,
    );

    expect(failure).toMatchObject({ status: 502, code: undefined });
  });
});
