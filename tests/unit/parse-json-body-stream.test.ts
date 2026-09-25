import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  countingStream,
  settle,
  streamedRequest,
  utf8Chunks,
} from "../fixtures/counting-stream";

vi.mock("@/server/env", () => ({ env: { TRUSTED_PROXY_HOPS: 0 } }));
import { parseJsonBody } from "@/server/http/request";

/**
 * The JSON boundary, read as a stream.
 *
 * The body arrives as a ReadableStream whose pulls are counted, so what is
 * under test is how much of it the boundary asks for, not only which status it
 * answers. A limit that is enforced after the whole body was buffered answers
 * the same 413 as one enforced as the bytes arrive, and only the pull count and
 * the cancel tell them apart.
 *
 * What these tests can prove is bounded: the boundary never retains or copies
 * more than its limit and stops asking for more. They cannot prove anything
 * about a chunk the runtime already allocated before handing it over — that
 * memory exists before the application sees it, and no reader can refuse it.
 */

const LIMIT = 64;
const anything = z.unknown();
const payload = z.object({ text: z.string() });

/** A JSON object of exactly `bytes` UTF-8 bytes, padded with trailing spaces. */
function jsonOfBytes(bytes: number): string {
  const body = JSON.stringify({ text: "x" });
  return body.padEnd(bytes, " ");
}

async function errorOf(result: Awaited<ReturnType<typeof parseJsonBody>>) {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("expected a refusal");
  return {
    status: result.response.status,
    body: (await result.response.json()) as {
      error: { code: string; message: string };
    },
  };
}

afterEach(() => vi.restoreAllMocks());

describe("parseJsonBody as a bounded stream reader", () => {
  it("stops reading a body with no Content-Length once it passes the limit", async () => {
    // Forty 16-byte chunks: the fifth crosses 64 bytes, and 35 are never needed.
    const { stream, state } = countingStream(
      Array.from({ length: 40 }, () => new Uint8Array(16).fill(0x20)),
    );
    const request = streamedRequest(stream);
    expect(request.headers.get("content-length")).toBeNull();

    const refused = await errorOf(await parseJsonBody(request, anything, LIMIT));

    expect(refused.status).toBe(413);
    expect(refused.body.error.code).toBe("payload_too_large");
    await settle();
    expect(state.pulls).toBe(5);
    expect(state.cancelled).toBe(true);
    expect(state.cancelReason).toBeInstanceOf(Error);
    expect(String((state.cancelReason as Error).message)).toMatch(/64 bytes/);
  });

  /**
   * A refusal that stopped reading mid-body leaves the rest of that body unread
   * on the connection, so the connection cannot carry another request: the
   * server's HTTP parser would read the leftover body as the next request line.
   * `Connection: close` tells the server to end it after the 413 rather than
   * keep it alive and hang the next request on it. A declared oversize was
   * never read at all, and a post-parse refusal read the whole body, so both
   * leave the connection clean and keep it.
   */
  it("closes the connection only when it stopped reading partway through a body", async () => {
    const midStream = countingStream(utf8Chunks(" ".repeat(4096), 32));
    const stopped = await parseJsonBody(
      streamedRequest(midStream.stream),
      anything,
      LIMIT,
    );
    expect(!stopped.ok && stopped.response.status).toBe(413);
    expect(!stopped.ok && stopped.response.headers.get("connection")).toBe("close");

    const declared = countingStream(utf8Chunks(" ".repeat(4096), 32));
    const early = await parseJsonBody(
      streamedRequest(declared.stream, { "content-length": "4096" }),
      anything,
      LIMIT,
    );
    expect(!early.ok && early.response.status).toBe(413);
    expect(!early.ok && early.response.headers.get("connection")).toBeNull();

    const body = JSON.stringify({ kind: "small" }).padEnd(40, " ");
    const whole = countingStream(utf8Chunks(body, 16));
    const afterParse = await parseJsonBody(
      streamedRequest(whole.stream),
      anything,
      LIMIT,
      () => 32,
    );
    expect(!afterParse.ok && afterParse.response.status).toBe(413);
    expect(!afterParse.ok && afterParse.response.headers.get("connection")).toBeNull();
  });

  it("does not trust a Content-Length that understates the body", async () => {
    const { stream, state } = countingStream(utf8Chunks(" ".repeat(4096), 32));

    const refused = await errorOf(
      await parseJsonBody(
        streamedRequest(stream, { "content-length": "2" }),
        anything,
        LIMIT,
      ),
    );

    expect(refused.status).toBe(413);
    await settle();
    // The third 32-byte chunk is the one that crosses 64.
    expect(state.pulls).toBe(3);
    expect(state.cancelled).toBe(true);
  });

  it("refuses a declared oversize without reading a byte", async () => {
    const { stream, state } = countingStream(utf8Chunks(" ".repeat(4096), 32));

    const refused = await errorOf(
      await parseJsonBody(
        streamedRequest(stream, { "content-length": "4096" }),
        anything,
        LIMIT,
      ),
    );

    expect(refused.status).toBe(413);
    await settle();
    expect(state.pulls).toBe(0);
    expect(state.cancelled).toBe(true);
  });

  it("reads a malformed Content-Length as no information at all", async () => {
    const { stream } = countingStream(utf8Chunks(jsonOfBytes(LIMIT), 7));

    const accepted = await parseJsonBody(
      streamedRequest(stream, { "content-length": "lots" }),
      payload,
      LIMIT,
    );

    expect(accepted).toEqual({ ok: true, data: { text: "x" } });
  });

  it("accepts a body of exactly the limit and refuses the next byte", async () => {
    const exact = countingStream(utf8Chunks(jsonOfBytes(LIMIT), 10));
    await expect(
      parseJsonBody(streamedRequest(exact.stream), payload, LIMIT),
    ).resolves.toEqual({ ok: true, data: { text: "x" } });
    expect(exact.state.cancelled).toBe(false);

    const over = countingStream(utf8Chunks(jsonOfBytes(LIMIT + 1), 10));
    const refused = await errorOf(
      await parseJsonBody(streamedRequest(over.stream), payload, LIMIT),
    );
    expect(refused.status).toBe(413);
    expect(over.state.cancelled).toBe(true);
  });

  it("counts UTF-8 bytes, not characters, and decodes a code point split across chunks", async () => {
    // 界 is three bytes. Two-byte chunks put every one of them across a boundary.
    const text = "界".repeat(10);
    const body = JSON.stringify({ text });
    expect(new TextEncoder().encode(body).byteLength).toBe(41);
    const { stream } = countingStream(utf8Chunks(body, 2));

    await expect(
      parseJsonBody(streamedRequest(stream), payload, LIMIT),
    ).resolves.toEqual({ ok: true, data: { text } });

    // 22 characters of JSON, 71 bytes on the wire: over a 64-byte limit.
    const wide = JSON.stringify({ text: "界".repeat(20) });
    expect(wide.length).toBeLessThan(LIMIT);
    const over = countingStream(utf8Chunks(wide, 2));
    const refused = await errorOf(
      await parseJsonBody(streamedRequest(over.stream), payload, LIMIT),
    );
    expect(refused.status).toBe(413);
  });

  it("answers malformed JSON with the same 400 as before", async () => {
    const { stream } = countingStream(utf8Chunks('{"text": ', 4));

    const refused = await errorOf(
      await parseJsonBody(streamedRequest(stream), payload, LIMIT),
    );

    expect(refused).toEqual({
      status: 400,
      body: { error: { code: "bad_request", message: "Body is not valid JSON." } },
    });
  });

  it("answers a body that errors mid-read as unreadable", async () => {
    const { stream } = countingStream(utf8Chunks(jsonOfBytes(LIMIT), 8), {
      failAt: 2,
    });

    const refused = await errorOf(
      await parseJsonBody(streamedRequest(stream), payload, LIMIT),
    );

    expect(refused).toEqual({
      status: 400,
      body: { error: { code: "bad_request", message: "Could not read body." } },
    });
  });

  it("answers a client abort mid-upload as unreadable", async () => {
    const { stream } = countingStream(utf8Chunks(jsonOfBytes(LIMIT), 8), {
      failAt: 1,
      failWith: new DOMException("The operation was aborted.", "AbortError"),
    });

    const refused = await errorOf(
      await parseJsonBody(streamedRequest(stream), payload, LIMIT),
    );

    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toBe("Could not read body.");
  });

  it("reads an absent or whitespace-only body as an empty object", async () => {
    const empty = z.object({ regenerate: z.boolean().default(false) });

    await expect(
      parseJsonBody(new Request("http://localhost/", { method: "POST" }), empty),
    ).resolves.toEqual({ ok: true, data: { regenerate: false } });

    const { stream } = countingStream(utf8Chunks(" \n\t\r\n  ", 3));
    await expect(parseJsonBody(streamedRequest(stream), empty)).resolves.toEqual({
      ok: true,
      data: { regenerate: false },
    });
  });

  /**
   * The crossing chunk must be refused by its length alone.
   *
   * Every copy path a reader could plausibly take is watched: the typed-array
   * copies (`slice`, and `set` with the chunk as the source), a view that
   * would keep it reachable (`subarray`), Node's `Buffer.from`/`concat`, the
   * backing buffer's own `slice`, and decoding. A reader that copied first and
   * counted after would trip one of them even though it answered the same 413.
   * What stays unobservable is a hand-written byte loop over the chunk; no
   * spy on a typed array can see element reads.
   */
  it("never copies, keeps or decodes a chunk that would cross the limit", async () => {
    const oversized = new Uint8Array(LIMIT + 1).fill(0x20);
    const decode = vi.spyOn(TextDecoder.prototype, "decode");
    const set = vi.spyOn(Uint8Array.prototype, "set");
    const slice = vi.spyOn(Uint8Array.prototype, "slice");
    const subarray = vi.spyOn(Uint8Array.prototype, "subarray");
    const bufferSlice = vi.spyOn(ArrayBuffer.prototype, "slice");
    const bufferFrom = vi.spyOn(Buffer, "from");
    const bufferConcat = vi.spyOn(Buffer, "concat");
    const { stream, state } = countingStream([oversized]);

    const result = await parseJsonBody(streamedRequest(stream), anything, LIMIT);

    // Checked before the refusal is read: decoding the error envelope is this
    // test's own work, not the boundary's.
    const touched = (value: unknown) =>
      value === oversized || value === oversized.buffer;
    expect(decode).not.toHaveBeenCalled();
    expect(set.mock.calls.some(([source]) => touched(source))).toBe(false);
    expect(slice.mock.contexts.some(touched)).toBe(false);
    expect(subarray.mock.contexts.some(touched)).toBe(false);
    expect(bufferSlice.mock.contexts.some(touched)).toBe(false);
    expect(bufferFrom.mock.calls.some(([source]) => touched(source))).toBe(false);
    expect(
      bufferConcat.mock.calls.some(([list]) => Array.from(list).some(touched)),
    ).toBe(false);
    expect(state.pulls).toBe(1);
    expect(state.cancelled).toBe(true);
    expect((await errorOf(result)).status).toBe(413);
  });

  it("applies the per-body limit to the bytes on the wire after parsing", async () => {
    // The stream ceiling admits it; the callback, which sees the parsed kind,
    // does not. Whitespace the schema never sees still counts.
    const body = JSON.stringify({ kind: "small" }).padEnd(40, " ");
    const limitFor = (value: unknown) =>
      (value as { kind?: string }).kind === "small" ? 32 : LIMIT;
    const { stream } = countingStream(utf8Chunks(body, 16));

    const refused = await errorOf(
      await parseJsonBody(streamedRequest(stream), anything, LIMIT, limitFor),
    );

    expect(refused.status).toBe(413);
  });
});
