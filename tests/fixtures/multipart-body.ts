/**
 * Multipart bodies as the bytes a client puts on the wire.
 *
 * The upload routes are tested against real `multipart/form-data`, never a
 * stubbed `formData()`: what is under test is how much of a body the boundary
 * reads before it refuses, and a stub has no bytes to count. Two sources:
 * `formDataBody` has undici encode a real `FormData` exactly as `fetch` would,
 * and `multipartChunks` writes the grammar by hand for the bodies no honest
 * encoder produces — duplicate parts, oversized headers, a missing close.
 *
 * Bodies are kept as chunk lists rather than one buffer so a many-megabyte
 * file can be a few distinct buffers repeated, and so the counting stream can
 * show exactly which chunk a refusal stopped at.
 *
 * Every part header is its own chunk ending in the blank line's CRLF, and the
 * parser holds that CRLF back — it could be the start of the next delimiter —
 * until the following chunk arrives. So a part's headers are complete, and a
 * refusal decided from them lands, while the part's first body chunk is being
 * parsed: one pull after the header's own, and before a byte of that body is
 * kept.
 */

export const BOUNDARY = "cyclefitTestBoundary7MA4YWxkTrZu0gW";
export const MULTIPART_TYPE = `multipart/form-data; boundary=${BOUNDARY}`;

const encoder = new TextEncoder();

export type PartSpec = {
  /** Omitted: a Content-Disposition with no name at all. */
  name?: string;
  filename?: string;
  contentType?: string;
  /** Extra header lines, written before Content-Disposition. */
  headers?: readonly string[];
  /** Replaces every header line, Content-Disposition included. */
  rawHeaders?: string;
  body: string | Uint8Array | readonly Uint8Array[];
};

function headerBlock(part: PartSpec): string {
  if (part.rawHeaders !== undefined) return part.rawHeaders;

  const disposition = [
    "form-data",
    ...(part.name === undefined ? [] : [`name="${part.name}"`]),
    ...(part.filename === undefined ? [] : [`filename="${part.filename}"`]),
  ].join("; ");

  return [
    ...(part.headers ?? []),
    `Content-Disposition: ${disposition}`,
    ...(part.contentType === undefined ? [] : [`Content-Type: ${part.contentType}`]),
  ].join("\r\n");
}

function bodyChunks(body: PartSpec["body"]): Uint8Array[] {
  if (typeof body === "string") return [encoder.encode(body)];
  if (body instanceof Uint8Array) return [body];
  return [...body];
}

/**
 * One chunk per part header, the part's own chunks, and the close delimiter.
 *
 * `closed: false` leaves the close delimiter off, which is how a truncated
 * upload looks. `epilogue` is written after it as its own chunk — legal MIME
 * that the parser must ignore, and the chunk a split TCP read produces when
 * the close delimiter's trailing CRLF arrives on its own.
 */
export function multipartChunks(
  parts: readonly PartSpec[],
  options: { boundary?: string; closed?: boolean; epilogue?: string } = {},
): Uint8Array[] {
  const boundary = options.boundary ?? BOUNDARY;
  const chunks: Uint8Array[] = [];

  parts.forEach((part, index) => {
    const lead = index === 0 ? "" : "\r\n";
    chunks.push(encoder.encode(`${lead}--${boundary}\r\n${headerBlock(part)}\r\n\r\n`));
    for (const chunk of bodyChunks(part.body)) chunks.push(chunk);
  });

  if (options.closed !== false) {
    const lead = parts.length === 0 ? "" : "\r\n";
    chunks.push(
      encoder.encode(
        `${lead}--${boundary}--${options.epilogue === undefined ? "\r\n" : ""}`,
      ),
    );
    if (options.epilogue !== undefined) chunks.push(encoder.encode(options.epilogue));
  }

  return chunks;
}

/**
 * `bytes` of content in chunks of at most `chunkSize`, reusing one buffer for
 * every full chunk: sixty megabytes of upload costs one chunk of test memory.
 */
export function filledChunks(
  bytes: number,
  chunkSize = 64 * 1024,
  fill = 0x61,
): Uint8Array[] {
  const full = new Uint8Array(chunkSize).fill(fill);
  const chunks: Uint8Array[] = [];
  for (let left = bytes; left > 0; left -= chunkSize) {
    chunks.push(left >= chunkSize ? full : new Uint8Array(left).fill(fill));
  }
  return chunks;
}

/** A chunk list as one buffer, for a body a client sends in one write. */
export function joinedChunks(chunks: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const whole = new Uint8Array(byteLength(chunks));
  let offset = 0;
  for (const chunk of chunks) {
    whole.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return whole;
}

/**
 * Bodies with broken framing, each built around `file`, a part the form
 * accepts, so only the framing is wrong.
 *
 * Busboy up to 3.2.2 went silent on every one of these — no 'finish', no
 * 'error', and sometimes no write callback — after a delimiter lookalike, a
 * delimiter inside a part's header block, or a delimiter followed by a single
 * dash. They left the reader waiting forever before it put a deadline on the
 * parser. Busboy 3.2.6 finishes on all of them: it ends a part at the first
 * `CRLF--boundary` it meets, whatever follows, and skips a part whose header
 * block is cut off. A request built from any of them must settle either way.
 */
export function malformedFramingBodies(file: PartSpec): Record<string, Uint8Array[]> {
  const open = joinedChunks(multipartChunks([file], { closed: false }));
  const close = `\r\n--${BOUNDARY}--`;
  const one = (...parts: (string | Uint8Array)[]) => [
    joinedChunks(
      parts.map((part) => (typeof part === "string" ? encoder.encode(part) : part)),
    ),
  ];

  return {
    "a delimiter lookalike after the file": one(
      open,
      `\r\n--${BOUNDARY}X junk${close}`,
    ),
    "a delimiter followed by a bare CR": one(open, `\r\n--${BOUNDARY}\rjunk${close}`),
    "a close delimiter inside the next part's header block": one(
      open,
      `\r\n--${BOUNDARY}\r\nContent-Disposition: form-data; name="title"${close}\r\n`,
    ),
    "the same, the second part in its own chunk": [
      open,
      encoder.encode(
        `\r\n--${BOUNDARY}\r\nContent-Disposition: form-data; name="title"${close}\r\n`,
      ),
    ],
    "a header block that never ends, before any file": one(
      `--${BOUNDARY}\r\nX: y${close}\r\n`,
    ),
    "a header-less part ahead of the file": one(
      `--${BOUNDARY}\r\njunk\r\n`,
      open,
      `${close}\r\n`,
    ),
    "a delimiter lookalike inside the file's data": one(
      joinedChunks(
        multipartChunks([{ ...file, body: `aa\r\n--${BOUNDARY}bb` }], {
          closed: false,
        }),
      ),
      `${close}\r\n`,
    ),
    "a delimiter with one dash, twice, then more": [
      ...one(open, `\r\n--${BOUNDARY}-\r\n--${BOUNDARY}-`),
      encoder.encode("x"),
    ],
  };
}

/**
 * Bodies with broken framing that the parser refuses rather than reads
 * leniently, each built around `file`: what a route must answer with a 400
 * and never hand to its service.
 */
export function refusedFramingBodies(file: PartSpec): Record<string, Uint8Array[]> {
  return {
    "a form that never closes": multipartChunks([file], { closed: false }),
    "a body framed by another boundary": multipartChunks([file], {
      boundary: "someOtherBoundary",
    }),
    "a header block that never ends, before any file":
      malformedFramingBodies(file)["a header block that never ends, before any file"]!,
  };
}

/** The total byte length of a chunk list, for a truthful Content-Length. */
export function byteLength(chunks: readonly Uint8Array[]): number {
  return chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
}

/**
 * A `FormData` encoded by undici, as `fetch` would send it: the real boundary,
 * the real Content-Type and the real bytes, re-cut into `chunkSize` pieces so a
 * counting stream can serve them.
 */
export async function formDataBody(
  form: FormData,
  chunkSize = 16 * 1024,
): Promise<{ chunks: Uint8Array[]; contentType: string }> {
  const encoded = new Request("http://localhost/encode", {
    method: "POST",
    body: form,
  });
  const contentType = encoded.headers.get("content-type");
  if (contentType === null) throw new Error("undici set no multipart Content-Type");

  const bytes = new Uint8Array(await encoded.arrayBuffer());
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    chunks.push(bytes.subarray(offset, offset + chunkSize));
  }
  return { chunks, contentType };
}
