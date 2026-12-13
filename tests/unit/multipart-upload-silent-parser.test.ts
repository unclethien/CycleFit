import { afterEach, describe, expect, it, vi } from "vitest";
import type * as BusboyModule from "@fastify/busboy";

import { countingStream, settle, streamedRequest } from "../fixtures/counting-stream";
import {
  MULTIPART_TYPE,
  filledChunks,
  multipartChunks,
} from "../fixtures/multipart-body";

/**
 * The reader's deadline on a parser that stops answering.
 *
 * Busboy up to 3.2.2 went silent on some broken framings: no 'finish', no
 * 'error', and sometimes no callback for a write. 3.2.6 answers every framing
 * the other tests know, so the deadline is exercised here against a busboy
 * made silent on purpose: once `silence` is set, a write's callback or the
 * parser's 'finish' is swallowed.
 */

const silence = { writes: false, finish: false };

vi.mock("@fastify/busboy", async (importOriginal) => {
  const real = await importOriginal<typeof BusboyModule>();
  const Busboy = ((options: Parameters<typeof real.Busboy>[0]) => {
    const parser = real.Busboy(options);
    const write = parser._write.bind(parser);
    parser._write = (chunk, encoding, callback) => {
      if (silence.writes) return;
      write(chunk, encoding, callback);
    };
    const emit = parser.emit.bind(parser);
    parser.emit = ((event: string | symbol, ...args: unknown[]) =>
      event === "finish" && silence.finish
        ? false
        : emit(event, ...args)) as typeof parser.emit;
    return parser;
  }) as typeof real.Busboy;
  return { ...real, Busboy, default: Busboy };
});
vi.mock("@/server/env", () => ({ env: { TRUSTED_PROXY_HOPS: 0 } }));
import {
  readMultipartUpload,
  type MultipartUploadSpec,
} from "@/server/http/multipart-upload";

const SPEC: MultipartUploadSpec<never> = {
  fileField: "file",
  textFields: {},
  maxParts: 2,
  maxFileBytes: 256,
  fileCapFor: () => 256,
};

const png = (bytes: number) => ({
  name: "file",
  filename: "a.png",
  contentType: "image/png",
  body: filledChunks(bytes, 16),
});

/** The call's outcome, or "unsettled" if it has not settled within `ms`. */
async function within<T>(pending: Promise<T>, ms = 1000): Promise<T | "unsettled"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"unsettled">((resolve) => {
    timer = setTimeout(() => resolve("unsettled"), ms);
  });
  try {
    return await Promise.race([pending, late]);
  } finally {
    clearTimeout(timer);
  }
}

afterEach(() => {
  silence.writes = false;
  silence.finish = false;
});

describe("readMultipartUpload against a parser that goes silent", () => {
  it("refuses as malformed and cancels the rest of a body once a write goes unanswered", async () => {
    silence.writes = true;
    const chunks = multipartChunks([png(160)]);
    const counted = countingStream(chunks);

    const result = await within(
      readMultipartUpload(
        streamedRequest(counted.stream, { "content-type": MULTIPART_TYPE }),
        SPEC,
      ),
    );
    await settle();

    expect(result).toEqual({ ok: false, reason: "malformed", unreadTail: true });
    expect(counted.state.cancelled).toBe(true);
    expect(counted.state.pulls).toBe(1);
  });

  it("refuses as malformed when the parser never finishes the form", async () => {
    silence.finish = true;
    const counted = countingStream(multipartChunks([png(10)]));

    const result = await within(
      readMultipartUpload(
        streamedRequest(counted.stream, { "content-type": MULTIPART_TYPE }),
        SPEC,
      ),
    );
    await settle();

    expect(result).toEqual({ ok: false, reason: "malformed", unreadTail: false });
    expect(counted.state.cancelled).toBe(false);
  });

  it("reads the same body whole when the parser answers", async () => {
    const counted = countingStream(multipartChunks([png(160)]));

    const result = await within(
      readMultipartUpload(
        streamedRequest(counted.stream, { "content-type": MULTIPART_TYPE }),
        SPEC,
      ),
    );

    expect(result).not.toBe("unsettled");
    if (result === "unsettled" || !result.ok) throw new Error("expected an upload");
    expect(result.file.bytes.byteLength).toBe(160);
  });
});
