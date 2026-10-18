import { beforeEach, describe, expect, it, vi } from "vitest";

import { deleteInspiration, postDrain } from "@/lib/inspiration/client";

/**
 * The inbox's bodiless writes still name their content type.
 *
 * A proxy in front of the server may forward a POST or DELETE with no body as
 * chunked, and the server judges a write by the type it declares. A write that
 * names none would be refused as an undeclared body.
 */

const seen = vi.hoisted(() => ({
  calls: [] as { url: string; init: RequestInit | undefined }[],
}));

vi.mock("@/lib/query/account-fetch", () => ({
  accountFetch: vi.fn(async (url: string, init?: RequestInit) => {
    seen.calls.push({ url, init });
    return new Response(JSON.stringify({ processed: [] }), { status: 200 });
  }),
}));

beforeEach(() => {
  seen.calls.length = 0;
});

function contentTypeOf(call: { init: RequestInit | undefined } | undefined) {
  return new Headers(call?.init?.headers).get("content-type");
}

describe("inspiration client writes", () => {
  it("names JSON on the drain request, which has no body", async () => {
    await postDrain();

    expect(seen.calls).toHaveLength(1);
    expect(seen.calls[0]?.init?.method).toBe("POST");
    expect(seen.calls[0]?.init?.body).toBeUndefined();
    expect(contentTypeOf(seen.calls[0])).toBe("application/json");
  });

  it("names JSON on a delete, which has no body", async () => {
    await deleteInspiration("0198a1c2-0000-7000-8000-000000000001");

    expect(seen.calls).toHaveLength(1);
    expect(seen.calls[0]?.init?.method).toBe("DELETE");
    expect(seen.calls[0]?.init?.body).toBeUndefined();
    expect(contentTypeOf(seen.calls[0])).toBe("application/json");
  });
});
