import { describe, expect, it } from "vitest";

import {
  declaredLengthExceeds,
  discardBody,
  readBoundedBody,
} from "@/server/http/bounded-body";

import { countingStream, settle, utf8Chunks } from "../fixtures/counting-stream";

/**
 * The byte reader on its own, below the JSON boundary.
 *
 * `parse-json-body-stream.test.ts` covers the statuses a route answers with;
 * this covers what the reader keeps and what it asks the stream for. As there,
 * the claim is about memory the application retains or copies and pulls it
 * makes — a chunk the runtime allocated before handing it over is outside what
 * any reader can refuse.
 */

describe("declaredLengthExceeds", () => {
  const headers = (value: string) => new Headers({ "content-length": value });

  it("refuses early only on a plain decimal length past the limit", () => {
    expect(declaredLengthExceeds(headers("65"), 64)).toBe(true);
    expect(declaredLengthExceeds(headers("64"), 64)).toBe(false);
    expect(declaredLengthExceeds(new Headers(), 64)).toBe(false);
  });

  it.each(["", "0x100", "1e9", "-1", "12 34", "lots"])(
    "reads %j as no information rather than as a size",
    (value) => {
      expect(declaredLengthExceeds(headers(value), 64)).toBe(false);
    },
  );
});

describe("readBoundedBody", () => {
  it("reads an absent body as empty", async () => {
    await expect(readBoundedBody(null, 64)).resolves.toEqual({
      ok: true,
      bytes: new Uint8Array(0),
    });
  });

  it("joins accepted chunks into exactly the counted bytes", async () => {
    const text = "a界b".repeat(8);
    const { stream, state } = countingStream(utf8Chunks(text, 5));

    const read = await readBoundedBody(stream, 64);

    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.bytes.byteLength).toBe(40);
    expect(new TextDecoder().decode(read.bytes)).toBe(text);
    // Eight chunks and the pull that closed the stream.
    expect(state.pulls).toBe(9);
    expect(state.cancelled).toBe(false);
  });

  it("cancels with a reason at the crossing chunk and asks for nothing after it", async () => {
    const { stream, state } = countingStream(
      Array.from({ length: 100 }, () => new Uint8Array(10)),
    );

    await expect(readBoundedBody(stream, 64)).resolves.toEqual({
      ok: false,
      reason: "too_large",
    });

    await settle();
    expect(state.pulls).toBe(7);
    expect(state.cancelled).toBe(true);
    expect(state.cancelReason).toBeInstanceOf(RangeError);
  });

  it("counts a byte view that is not a Uint8Array by its bytes, not its elements", async () => {
    // 20 elements, 40 bytes: within a 40-byte limit, past a 39-byte one.
    // The stream is typed as bytes, which is exactly the claim under test.
    const view = () => new Uint16Array(20).fill(0x2020) as unknown as Uint8Array;

    const read = await readBoundedBody(countingStream([view()]).stream, 40);
    expect(read.ok && read.bytes.byteLength).toBe(40);

    await expect(readBoundedBody(countingStream([view()]).stream, 39)).resolves.toEqual(
      { ok: false, reason: "too_large" },
    );
  });

  it("answers a stream that errors as unreadable", async () => {
    const { stream } = countingStream([new Uint8Array(4)], { failAt: 1 });

    await expect(readBoundedBody(stream, 64)).resolves.toEqual({
      ok: false,
      reason: "unreadable",
    });
  });

  it("answers a stream of something other than bytes as unreadable, and stops it", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue("not bytes" as unknown as Uint8Array);
      },
      cancel() {
        cancelled = true;
      },
    });

    await expect(readBoundedBody(stream, 64)).resolves.toEqual({
      ok: false,
      reason: "unreadable",
    });
    await settle();
    expect(cancelled).toBe(true);
  });

  it("answers a body someone else is already reading as unreadable", async () => {
    const { stream } = countingStream([new Uint8Array(4)]);
    stream.getReader();

    await expect(readBoundedBody(stream, 64)).resolves.toEqual({
      ok: false,
      reason: "unreadable",
    });
  });
});

describe("discardBody", () => {
  it("cancels an unread body without pulling from it", async () => {
    const { stream, state } = countingStream([new Uint8Array(4)]);

    discardBody(stream, 64);

    await settle();
    expect(state.pulls).toBe(0);
    expect(state.cancelled).toBe(true);
  });

  it("leaves a locked body and an absent one alone", async () => {
    const { stream, state } = countingStream([new Uint8Array(4)]);
    stream.getReader();

    expect(() => discardBody(stream, 64)).not.toThrow();
    expect(() => discardBody(null, 64)).not.toThrow();
    await settle();
    expect(state.cancelled).toBe(false);
  });
});
