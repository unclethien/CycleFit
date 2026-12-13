import { describe, expect, it, vi } from "vitest";

import { countingStream, settle, streamedRequest } from "../fixtures/counting-stream";
import {
  BOUNDARY,
  MULTIPART_TYPE,
  filledChunks,
  byteLength,
  formDataBody,
  joinedChunks,
  multipartChunks,
  malformedFramingBodies,
  type PartSpec,
} from "../fixtures/multipart-body";

vi.mock("@/server/env", () => ({ env: { TRUSTED_PROXY_HOPS: 0 } }));
import {
  MULTIPART_ENVELOPE_BYTES,
  MULTIPART_PART_HEADER_BYTES,
  readMultipartUpload,
  type MultipartUpload,
  type MultipartUploadSpec,
} from "@/server/http/multipart-upload";

/**
 * The multipart reader, fed real multipart bytes through a stream that counts
 * its pulls.
 *
 * A limit enforced after the whole body was parsed answers the same refusal as
 * one enforced as the bytes arrive; only the pull count and the cancel tell
 * them apart, so most tests here assert both. The caps are small so that "the
 * cap" and "one byte more" are exact and cheap; the routes' own caps are
 * exercised in their route tests.
 */

const PNG_CAP = 64;
const VIDEO_CAP = 256;

const SPEC: MultipartUploadSpec<"title" | "notes"> = {
  fileField: "file",
  textFields: { title: 16, notes: 32 },
  maxParts: 3,
  maxFileBytes: VIDEO_CAP,
  fileCapFor: ({ mimeType }) =>
    mimeType === "image/png" ? PNG_CAP : mimeType === "video/mp4" ? VIDEO_CAP : null,
};

function png(bytes: number, chunkSize = 16): PartSpec {
  return {
    name: "file",
    filename: "a.png",
    contentType: "image/png",
    body: filledChunks(bytes, chunkSize),
  };
}

async function read(
  chunks: Uint8Array[],
  headers: Record<string, string> = { "content-type": MULTIPART_TYPE },
  spec: MultipartUploadSpec<string> = SPEC,
  options: { failAt?: number } = {},
) {
  const counted = countingStream(chunks, options);
  const result = await readMultipartUpload(
    streamedRequest(counted.stream, headers),
    spec,
  );
  await settle();
  return { result, state: counted.state };
}

function refusalOf<F extends string>(result: MultipartUpload<F>) {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("expected a refusal");
  return result;
}

function acceptedOf<F extends string>(result: MultipartUpload<F>) {
  if (!result.ok) throw new Error(`expected an upload, got ${result.reason}`);
  return result;
}

describe("readMultipartUpload on a well-formed form", () => {
  it("reads a form undici encoded, file and fields both", async () => {
    const form = new FormData();
    form.set("title", "Air squat");
    form.set(
      "file",
      new File([new Uint8Array(40).fill(7)], "clip.png", { type: "image/png" }),
    );
    const { chunks, contentType } = await formDataBody(form, 32);

    const { result, state } = await read(chunks, { "content-type": contentType });

    const upload = acceptedOf(result);
    expect(upload.file.mimeType).toBe("image/png");
    expect(upload.file.filename).toBe("clip.png");
    expect(upload.file.bytes).toEqual(new Uint8Array(40).fill(7));
    expect(upload.fields).toEqual({ title: "Air squat" });
    // Read to the end: every chunk and the closing pull.
    expect(state.pulls).toBe(chunks.length + 1);
    expect(state.cancelled).toBe(false);
  });

  it("reads the same form whether the file comes before its fields or after", async () => {
    const title: PartSpec = { name: "title", body: "Air squat" };
    const notes: PartSpec = { name: "notes", body: "slow down" };

    const first = acceptedOf(
      (await read(multipartChunks([png(10), title, notes]))).result,
    );
    const last = acceptedOf(
      (await read(multipartChunks([title, notes, png(10)]))).result,
    );

    expect(first.fields).toEqual({ title: "Air squat", notes: "slow down" });
    expect(last.fields).toEqual(first.fields);
    expect(last.file.bytes).toEqual(first.file.bytes);
  });

  it("hands over a fresh array holding exactly the file", async () => {
    const upload = acceptedOf((await read(multipartChunks([png(PNG_CAP, 7)]))).result);

    expect(upload.file.bytes).toBeInstanceOf(Uint8Array);
    expect(upload.file.bytes.byteLength).toBe(PNG_CAP);
    expect(upload.file.bytes.buffer.byteLength).toBe(PNG_CAP);
  });

  it("calls a part with no Content-Type text/plain, as busboy reports it", async () => {
    // The browser's `File.type` for such a part was the empty string; busboy
    // has no empty type and says text/plain. A route that accepted either has
    // to accept the second.
    const spec: MultipartUploadSpec<never> = {
      ...SPEC,
      textFields: {},
      fileCapFor: ({ mimeType }) => (mimeType === "text/plain" ? 64 : null),
    };
    const parts: PartSpec[] = [{ name: "file", filename: "export.csv", body: "a,b\n" }];

    const upload = acceptedOf(
      (await read(multipartChunks(parts), undefined, spec)).result,
    );

    expect(upload.file.mimeType).toBe("text/plain");
  });

  it("ignores an epilogue, even when the close delimiter's CRLF arrives alone", async () => {
    // Busboy ends its inner parser once the form is complete and swallows a
    // later write without calling back, so a CRLF split into its own chunk,
    // if it were written, would read as a parser gone silent and a
    // well-formed upload would be refused.
    const split = await read(multipartChunks([png(10)], { epilogue: "\r\n" }));
    const junk = await read(
      multipartChunks([png(10)], { epilogue: "\r\ntrailing junk" }),
    );

    expect(acceptedOf(split.result).file.bytes.byteLength).toBe(10);
    expect(acceptedOf(junk.result).file.bytes.byteLength).toBe(10);
    expect(split.state.cancelled).toBe(false);
  });

  it("finds a close delimiter cut across two chunks", async () => {
    const whole = multipartChunks([png(10)], { epilogue: "\r\n" });
    const close = whole.at(-2);
    if (!close) throw new Error("no close delimiter chunk");
    const cut = [
      ...whole.slice(0, -2),
      close.subarray(0, 5),
      close.subarray(5),
      whole.at(-1)!,
    ];

    const { result } = await read(cut);

    expect(acceptedOf(result).file.bytes.byteLength).toBe(10);
  });
});

describe("readMultipartUpload's size limits", () => {
  it("accepts a file of exactly its type's cap and refuses one byte more mid-stream", async () => {
    const atCap = await read(multipartChunks([png(PNG_CAP)]));
    expect(acceptedOf(atCap.result).file.bytes.byteLength).toBe(PNG_CAP);

    // Header chunk, then 16-byte chunks: the fifth body chunk is byte 65.
    const over = await read(multipartChunks([png(PNG_CAP + 1)]));
    const refusal = refusalOf(over.result);
    expect(refusal).toEqual({ ok: false, reason: "too_large", unreadTail: true });
    expect(over.state.pulls).toBe(6);
    expect(over.state.cancelled).toBe(true);
  });

  it("holds each type to its own cap, not the largest", async () => {
    // 100 bytes is inside the video cap and outside the image cap.
    const { result } = await read(multipartChunks([png(100)]));

    expect(refusalOf(result).reason).toBe("too_large");
  });

  it("refuses a type with no cap before reading a byte of it", async () => {
    const parts: PartSpec[] = [
      {
        name: "file",
        filename: "a.pdf",
        contentType: "application/pdf",
        body: filledChunks(4096, 16),
      },
    ];

    const { result, state } = await read(multipartChunks(parts));

    expect(refusalOf(result)).toEqual({
      ok: false,
      reason: "unsupported_type",
      unreadTail: true,
    });
    // Decided from the headers, which complete with the first body chunk.
    expect(state.pulls).toBe(2);
    expect(state.cancelled).toBe(true);
  });

  it("stops a body with no Content-Length once it passes the envelope", async () => {
    // A part with no disposition is skipped by busboy unread, so only the wire
    // count stands between it and an unbounded body.
    const junk: PartSpec = {
      rawHeaders: "Content-Type: text/plain",
      body: filledChunks(1024 * 1024),
    };
    const chunks = multipartChunks([junk, png(10)]);

    const { result, state } = await read(chunks);

    expect(refusalOf(result)).toEqual({
      ok: false,
      reason: "too_large",
      unreadTail: true,
    });
    // The envelope is the largest file plus the allowance: 64 KiB + 256 bytes,
    // so the second 64 KiB body chunk (the third pull) crosses it.
    expect(VIDEO_CAP + MULTIPART_ENVELOPE_BYTES).toBeLessThan(1 + 2 * 64 * 1024);
    expect(state.pulls).toBe(3);
    expect(state.cancelled).toBe(true);
  });

  it("does not trust a Content-Length that understates the body", async () => {
    const junk: PartSpec = {
      rawHeaders: "Content-Type: text/plain",
      body: filledChunks(1024 * 1024),
    };

    const { result, state } = await read(multipartChunks([junk, png(10)]), {
      "content-type": MULTIPART_TYPE,
      "content-length": "200",
    });

    expect(refusalOf(result).reason).toBe("too_large");
    expect(state.pulls).toBe(3);
  });

  it("refuses a declared oversize without reading a byte and keeps the connection", async () => {
    const chunks = multipartChunks([png(10)]);

    const { result, state } = await read(chunks, {
      "content-type": MULTIPART_TYPE,
      "content-length": String(VIDEO_CAP + MULTIPART_ENVELOPE_BYTES + 1),
    });

    expect(refusalOf(result)).toEqual({
      ok: false,
      reason: "too_large",
      unreadTail: false,
    });
    expect(state.pulls).toBe(0);
    expect(state.cancelled).toBe(true);
  });

  it("tightens the envelope to the file's own cap once its type is known", async () => {
    // With a 64 KiB video cap the form's envelope is 128 KiB, and an image's is
    // 64 KiB + 64 bytes. 70 KiB of skipped junk fits the first: once the PNG
    // part starts, what came before it already makes the body too large for
    // an image, though the same junk before a video is accepted.
    const spec: MultipartUploadSpec<never> = {
      ...SPEC,
      textFields: {},
      maxFileBytes: 64 * 1024,
      fileCapFor: ({ mimeType }) =>
        mimeType === "image/png"
          ? PNG_CAP
          : mimeType === "video/mp4"
            ? 64 * 1024
            : null,
    };
    const junk: PartSpec = {
      rawHeaders: "Content-Type: text/plain",
      body: filledChunks(70 * 1024, 1024),
    };
    const video: PartSpec = { ...png(10), filename: "a.mp4", contentType: "video/mp4" };

    const image = await read(multipartChunks([junk, png(10)]), undefined, spec);
    const clip = await read(multipartChunks([junk, video]), undefined, spec);

    expect(refusalOf(image.result).reason).toBe("too_large");
    expect(clip.result.ok).toBe(true);
  });

  it("refuses a huge text field at its byte cap without reading the rest", async () => {
    const notes: PartSpec = { name: "notes", body: filledChunks(1024 * 1024, 16) };

    const { result, state } = await read(multipartChunks([notes, png(10)]));

    expect(refusalOf(result)).toEqual({
      ok: false,
      reason: "field_too_large",
      unreadTail: true,
    });
    // Cap 32: the third 16-byte chunk crosses it, after the header chunk.
    expect(state.pulls).toBe(4);
    expect(state.cancelled).toBe(true);
  });

  it("accepts a text field of exactly its byte cap", async () => {
    const title: PartSpec = { name: "title", body: "t".repeat(16) };

    const upload = acceptedOf((await read(multipartChunks([title, png(10)]))).result);

    expect(upload.fields.title).toBe("t".repeat(16));
  });
});

describe("readMultipartUpload's part rules", () => {
  it("refuses an unknown part where it starts, however large it would be", async () => {
    // 1 KiB chunks, so the part's name decides before the wire count could.
    const extra: PartSpec = {
      name: "extra",
      body: filledChunks(10 * 1024 * 1024, 1024),
    };

    const { result, state } = await read(multipartChunks([png(10), extra]));

    expect(refusalOf(result)).toEqual({
      ok: false,
      reason: "unexpected_part",
      unreadTail: true,
    });
    // The PNG's header and body, the unknown part's header, and the first of
    // its body chunks, which completes that header: none of its body is kept.
    expect(state.pulls).toBe(4);
    expect(state.cancelled).toBe(true);
  });

  it("refuses a second file", async () => {
    const { result, state } = await read(multipartChunks([png(10), png(10), png(10)]));

    expect(refusalOf(result).reason).toBe("unexpected_part");
    // The first file's two chunks, then the second's header and first body chunk.
    expect(state.pulls).toBe(4);
  });

  it("refuses a repeated field among many tiny ones at the first repeat", async () => {
    const tiny = Array.from({ length: 200 }, (): PartSpec => ({
      name: "title",
      body: "x",
    }));

    const { result, state } = await read(multipartChunks([png(10), ...tiny]));

    expect(refusalOf(result).reason).toBe("unexpected_part");
    // PNG header + body, first title header + body, second title header + body.
    expect(state.pulls).toBe(6);
  });

  it("refuses more parts than the form has, even parts busboy skips", async () => {
    const nameless = Array.from({ length: 200 }, (): PartSpec => ({
      rawHeaders: "Content-Type: text/plain",
      body: "x",
    }));

    const { result, state } = await read(multipartChunks([...nameless, png(10)]));

    expect(refusalOf(result).reason).toBe("unexpected_part");
    expect(state.pulls).toBeLessThan(12);
    expect(state.cancelled).toBe(true);
  });

  it("refuses a part with a disposition but no name", async () => {
    const parts: PartSpec[] = [
      { rawHeaders: "Content-Disposition: form-data", body: "x" },
      png(10),
    ];

    const { result } = await read(multipartChunks(parts));

    expect(refusalOf(result).reason).toBe("unexpected_part");
  });

  it("refuses a file part that carries no filename, and a text part that does", async () => {
    const bare: PartSpec = { name: "file", contentType: "image/png", body: "x" };
    const titled: PartSpec = { name: "title", filename: "t.txt", body: "x" };

    expect(refusalOf((await read(multipartChunks([bare]))).result).reason).toBe(
      "missing_file",
    );
    expect(
      refusalOf((await read(multipartChunks([titled, png(10)]))).result).reason,
    ).toBe("unexpected_part");
  });

  it("refuses a form with no file after reading it whole", async () => {
    const { result, state } = await read(
      multipartChunks([{ name: "title", body: "x" }]),
    );

    expect(refusalOf(result)).toEqual({
      ok: false,
      reason: "missing_file",
      unreadTail: false,
    });
    expect(state.cancelled).toBe(false);
  });

  it("does not let a name like __proto__ pass for an allowed field", async () => {
    const { result } = await read(
      multipartChunks([{ name: "__proto__", body: "x" }, png(10)]),
    );

    expect(refusalOf(result).reason).toBe("unexpected_part");
  });
});

describe("readMultipartUpload on hostile or broken bodies", () => {
  it("bounds an oversized part header and refuses what is left of the part", async () => {
    // Past the header cap busboy drops the bytes silently: the pad line eats
    // the budget, the disposition is never parsed, and the part is skipped
    // unread — so the form has no file.
    const padded: PartSpec = {
      ...png(10),
      headers: [`X-Pad: ${"p".repeat(MULTIPART_PART_HEADER_BYTES)}`],
    };

    const { result } = await read(multipartChunks([padded]));

    expect(refusalOf(result).reason).toBe("missing_file");
  });

  it("refuses a name cut short by the header cap", async () => {
    const long: PartSpec = {
      rawHeaders: `Content-Disposition: form-data; name="file${"e".repeat(MULTIPART_PART_HEADER_BYTES)}"; filename="a.png"\r\nContent-Type: image/png`,
      body: "x",
    };

    const { result } = await read(multipartChunks([long]));

    expect(refusalOf(result).ok).toBe(false);
  });

  it("refuses a body whose boundary is not the declared one", async () => {
    const { result, state } = await read(
      multipartChunks([png(10)], { boundary: "someOtherBoundary" }),
    );

    expect(refusalOf(result)).toEqual({
      ok: false,
      reason: "malformed",
      unreadTail: false,
    });
    expect(state.cancelled).toBe(false);
  });

  it("refuses a form that never closes", async () => {
    const { result } = await read(multipartChunks([png(10)], { closed: false }));

    expect(refusalOf(result).reason).toBe("malformed");
  });

  it("refuses a Content-Type that is not multipart, or has no usable boundary", async () => {
    const chunks = multipartChunks([png(10)]);
    const types = [
      "application/x-www-form-urlencoded",
      "application/json",
      "multipart/form-data",
      "multipart/form-data; boundary=",
      "multipart/form-data; boundary",
      `multipart/form-data; boundary=${"b".repeat(71)}`,
      `multipart/form-data; boundary="${BOUNDARY}\\"x"`,
      `multipart/form-data; boundary=${BOUNDARY}; boundary=${BOUNDARY}`,
      `multipart/form-data; boundary*=utf-8''${BOUNDARY}`,
    ];

    for (const type of types) {
      const { result, state } = await read(chunks, { "content-type": type });
      expect(refusalOf(result), type).toEqual({
        ok: false,
        reason: "not_multipart",
        unreadTail: false,
      });
      expect(state.pulls, type).toBe(0);
    }
  });

  it("accepts a quoted boundary", async () => {
    const { result } = await read(multipartChunks([png(10)]), {
      "content-type": `multipart/form-data; boundary="${BOUNDARY}"`,
    });

    expect(result.ok).toBe(true);
  });

  it("refuses an upload whose client went away mid-body", async () => {
    const chunks = multipartChunks([png(PNG_CAP)]);

    const { result, state } = await read(chunks, undefined, SPEC, { failAt: 2 });

    expect(refusalOf(result)).toEqual({
      ok: false,
      reason: "unreadable",
      unreadTail: true,
    });
    expect(state.pulls).toBe(3);
  });

  it("refuses a request with no body", async () => {
    const request = new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "content-type": MULTIPART_TYPE },
    });

    const result = await readMultipartUpload(request, SPEC);

    expect(refusalOf(result).reason).toBe("not_multipart");
  });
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

describe("readMultipartUpload on broken framing", () => {
  const bodies = malformedFramingBodies(png(10));
  const TEN = "a".repeat(10);

  // Busboy ends a part at the first `CRLF--boundary`, whatever follows it, and
  // skips a part whose header block a delimiter cut off. So the file is the
  // bytes before that delimiter, and a form whose only part was cut off has
  // no file at all. Nothing past the framing is ever kept.
  const outcomes: Record<string, { file: string } | { reason: string }> = {
    "a delimiter lookalike after the file": { file: TEN },
    "a delimiter followed by a bare CR": { file: TEN },
    "a close delimiter inside the next part's header block": { file: TEN },
    "the same, the second part in its own chunk": { file: TEN },
    "a header block that never ends, before any file": { reason: "missing_file" },
    "a header-less part ahead of the file": { file: TEN },
    "a delimiter lookalike inside the file's data": { file: "aa" },
    "a delimiter with one dash, twice, then more": { file: TEN },
  };

  it("covers every body", () => {
    expect(Object.keys(outcomes).sort()).toEqual(Object.keys(bodies).sort());
  });

  it.each(Object.entries(bodies))("settles on %s", async (label, chunks) => {
    const counted = countingStream(chunks);
    const result = await within(
      readMultipartUpload(
        streamedRequest(counted.stream, { "content-type": MULTIPART_TYPE }),
        SPEC,
      ),
    );

    expect(result).not.toBe("unsettled");
    if (result === "unsettled") return;
    const expected = outcomes[label]!;
    if ("reason" in expected) {
      expect(refusalOf(result).reason).toBe(expected.reason);
    } else {
      const upload = acceptedOf(result);
      expect(new TextDecoder().decode(upload.file.bytes)).toBe(expected.file);
      expect(upload.fields).toEqual({});
    }
    await settle();
    expect(counted.state.cancelled).toBe(false);
  });

  it("still counts the bytes after a broken delimiter against the wire limit", async () => {
    const chunks = [
      ...bodies["a delimiter with one dash, twice, then more"]!,
      ...filledChunks(128 * 1024, 1024),
    ];
    const counted = countingStream(chunks);

    const result = await within(
      readMultipartUpload(
        streamedRequest(counted.stream, { "content-type": MULTIPART_TYPE }),
        SPEC,
      ),
    );
    await settle();

    expect(result).not.toBe("unsettled");
    if (result === "unsettled") return;
    expect(refusalOf(result)).toEqual({
      ok: false,
      reason: "too_large",
      unreadTail: true,
    });
    expect(counted.state.cancelled).toBe(true);
    expect(counted.state.pulls).toBeLessThan(chunks.length);
  });

  it("settles on a delimiter lookalike sent as one plain request body", async () => {
    const whole = joinedChunks(bodies["a delimiter lookalike after the file"]!);
    const request = new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "content-type": MULTIPART_TYPE },
      body: whole,
    });

    const result = await within(readMultipartUpload(request, SPEC));

    expect(result).not.toBe("unsettled");
    if (result === "unsettled") return;
    expect(new TextDecoder().decode(acceptedOf(result).file.bytes)).toBe(TEN);
  });

  it("still accepts a large file whose writes all meet the parser's backpressure", async () => {
    // 1 MiB writes are over every high-water mark inside busboy, so each write
    // is answered only after its part stream has drained: the deadline must
    // not mistake that for silence. The source is slow as well, which the
    // deadline never sees: it runs only while a write is with the parser.
    const spec: MultipartUploadSpec<never> = {
      ...SPEC,
      textFields: {},
      maxFileBytes: 8 * 1024 * 1024,
      fileCapFor: () => 8 * 1024 * 1024,
    };
    const chunks = multipartChunks([
      { ...png(0), body: filledChunks(6 * 1024 * 1024, 1024 * 1024) },
    ]);
    const slow = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          await new Promise((resolve) => setTimeout(resolve, 5));
          const chunk = chunks.shift();
          if (chunk) controller.enqueue(chunk);
          else controller.close();
        },
      },
      { highWaterMark: 0 },
    );

    const result = await within(
      readMultipartUpload(
        streamedRequest(slow, { "content-type": MULTIPART_TYPE }),
        spec,
      ),
      10_000,
    );

    expect(result).not.toBe("unsettled");
    if (result === "unsettled") return;
    expect(acceptedOf(result).file.bytes.byteLength).toBe(6 * 1024 * 1024);
  });
});

describe("readMultipartUpload at chunk seams", () => {
  const FORM_SPEC: MultipartUploadSpec<"inspirationId" | "title" | "notes" | "unit"> = {
    fileField: "file",
    textFields: { inspirationId: 64, title: 64, notes: 64, unit: 16 },
    maxParts: 5,
    maxFileBytes: 1024,
    fileCapFor: ({ mimeType }) => (mimeType === "image/png" ? 1024 : null),
  };
  const FIELDS = {
    inspirationId: "0192f2f0-0000-7000-8000-00000000000a",
    title: "Air squat",
    notes: "slow down",
    unit: "lb",
  };

  async function genuineForm() {
    const form = new FormData();
    for (const [name, value] of Object.entries(FIELDS)) form.set(name, value);
    form.set(
      "file",
      new File([new Uint8Array(40).fill(7)], "clip.png", { type: "image/png" }),
    );
    const { chunks, contentType } = await formDataBody(form, 1 << 20);
    return { whole: joinedChunks(chunks), contentType };
  }

  async function readCut(whole: Uint8Array, contentType: string, cuts: number[]) {
    const chunks: Uint8Array[] = [];
    let from = 0;
    for (const at of [...cuts, whole.byteLength]) {
      if (at > from) chunks.push(whole.subarray(from, at));
      from = at;
    }
    const counted = countingStream(chunks);
    return readMultipartUpload(
      streamedRequest(counted.stream, { "content-type": contentType }),
      FORM_SPEC,
    );
  }

  function expectWholeForm(result: MultipartUpload<string>, label: string) {
    if (!result.ok) throw new Error(`${label}: refused as ${result.reason}`);
    expect(result.fields, label).toEqual(FIELDS);
    expect(result.file.mimeType, label).toBe("image/png");
    expect(result.file.bytes, label).toEqual(new Uint8Array(40).fill(7));
  }

  it("keeps a header line whose CR ends a chunk", async () => {
    // The parser drops a part's last header line when a chunk ends on that
    // line's CR: a field arrives nameless and a file loses its type.
    const { whole, contentType } = await genuineForm();
    const text = new TextDecoder().decode(whole);
    const afterUnit = text.indexOf('name="unit"') + 'name="unit"'.length + 1;
    const afterType =
      text.indexOf("Content-Type: image/png") + "Content-Type: image/png".length + 1;
    expect(text[afterUnit - 1]).toBe("\r");
    expect(text[afterType - 1]).toBe("\r");

    expectWholeForm(await readCut(whole, contentType, [afterUnit]), "after unit's CR");
    expectWholeForm(
      await readCut(whole, contentType, [afterType]),
      "after the type's CR",
    );
  });

  it("reads a genuine form whole wherever one cut falls", async () => {
    const { whole, contentType } = await genuineForm();

    for (let at = 1; at < whole.byteLength; at += 1) {
      expectWholeForm(await readCut(whole, contentType, [at]), `cut at ${at}`);
    }
  });

  it("reads a genuine form whole in chunks of any small size", async () => {
    const { whole, contentType } = await genuineForm();

    for (let size = 1; size <= 48; size += 1) {
      const cuts: number[] = [];
      for (let at = size; at < whole.byteLength; at += size) cuts.push(at);
      expectWholeForm(await readCut(whole, contentType, cuts), `chunks of ${size}`);
    }
  });

  it("counts a held-back CR against the envelope once", async () => {
    // A preamble of CR-ended chunks brings the body to exactly the image's
    // envelope; every one of its CRs is held back into the next write.
    const file = multipartChunks([png(PNG_CAP)]);
    const limit = PNG_CAP + MULTIPART_ENVELOPE_BYTES;
    const preambleBytes = limit - byteLength(file);
    const line = new Uint8Array(1024).fill(0x61);
    line[1023] = 0x0d;
    const lines = Math.floor((preambleBytes - 2) / 1024);
    // The last piece ends the preamble on the CRLF the first delimiter needs.
    const last = new Uint8Array(preambleBytes - lines * 1024).fill(0x61);
    last.set([0x0d, 0x0a], last.byteLength - 2);
    const preamble = [...Array.from({ length: lines }, () => line), last];

    expect(lines).toBeGreaterThan(60);
    const exact = await read([...preamble, ...file]);
    const over = await read([new Uint8Array([0x61]), ...preamble, ...file]);

    expect(acceptedOf(exact.result).file.bytes.byteLength).toBe(PNG_CAP);
    expect(refusalOf(over.result).reason).toBe("too_large");
  });

  it("finds a close delimiter that starts on a held-back CR, and ignores a CR after it", async () => {
    const parts = multipartChunks([png(10)], { closed: false });
    const tail = new TextEncoder().encode(`\r\n--${BOUNDARY}--\r`);

    const { result, state } = await read([
      ...parts,
      tail.subarray(0, 1),
      tail.subarray(1),
      new TextEncoder().encode("\n"),
    ]);

    expect(acceptedOf(result).file.bytes.byteLength).toBe(10);
    expect(state.cancelled).toBe(false);
  });
});

describe("readMultipartUpload reads the boundary busboy reads", () => {
  const body = (boundary: string) => multipartChunks([png(10)], { boundary });

  it.each([
    ["an unquoted space", "multipart/form-data; boundary=Xy Z", "XyZ"],
    [
      "a spaced-out key ahead of the real one",
      "multipart/form-data; bound ary=evil; boundary=good",
      "evil",
    ],
    ["an unquoted tspecial", "multipart/form-data; boundary=a=b", "a=b"],
    ["an unquoted slash", "multipart/form-data; boundary=a/b", "a/b"],
    [
      "a starred key before the boundary",
      "multipart/form-data; x*=utf-8''a; boundary=good",
      "good",
    ],
    [
      "a backslash in a quoted parameter",
      'multipart/form-data; x="a\\"b"; boundary=good',
      "good",
    ],
    ["junk after a quoted value", 'multipart/form-data; boundary="good"junk', "good"],
    ["an empty parameter", "multipart/form-data;; boundary=good", "good"],
    ["a subtype with a suffix", "multipart/form-data-x; boundary=good", "good"],
  ])("refuses %s before reading", async (_label, contentType, used) => {
    const { result, state } = await read(body(used), { "content-type": contentType });

    expect(refusalOf(result)).toEqual({
      ok: false,
      reason: "not_multipart",
      unreadTail: false,
    });
    expect(state.pulls).toBe(0);
  });

  it.each([
    ["a quoted space", 'multipart/form-data; boundary="Xy Z"', "Xy Z"],
    ["quoted specials", `multipart/form-data; boundary="'()+_,-./:=?"`, "'()+_,-./:=?"],
    ["unquoted token specials", "multipart/form-data; boundary='+_-.", "'+_-."],
    ["an upper-case key and type", "Multipart/Form-Data; BOUNDARY=good", "good"],
    [
      "a parameter before it",
      "multipart/form-data; charset=utf-8; boundary=good",
      "good",
    ],
    [
      "a parameter after it",
      "multipart/form-data; boundary=good; charset=utf-8",
      "good",
    ],
    ["spaces around the equals sign", "multipart/form-data; boundary = good", "good"],
    ["a space before the semicolon", "multipart/form-data ; boundary=good", "good"],
    ["a trailing semicolon", "multipart/form-data; boundary=good;", "good"],
    [
      "a quoted semicolon in another parameter",
      'multipart/form-data; x="a; boundary=evil"; boundary=good',
      "good",
    ],
    [
      "a WebKit boundary",
      "multipart/form-data; boundary=----WebKitFormBoundaryx7MA4YWxkTrZu0gW",
      "----WebKitFormBoundaryx7MA4YWxkTrZu0gW",
    ],
    [
      "a Gecko boundary",
      "multipart/form-data; boundary=----geckoformboundary9f2c1d0e8a7b",
      "----geckoformboundary9f2c1d0e8a7b",
    ],
  ])("accepts %s", async (_label, contentType, used) => {
    const { result } = await read(body(used), { "content-type": contentType });

    expect(acceptedOf(result).file.bytes.byteLength).toBe(10);
  });
});
