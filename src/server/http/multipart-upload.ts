import "server-only";
import { Busboy, type BusboyFileStream, type BusboyInstance } from "@fastify/busboy";
import type { NextResponse } from "next/server";

import { declaredLengthExceeds, discardBody } from "@/server/http/bounded-body";
import { apiError } from "@/server/http/request";

/**
 * Reading an untrusted `multipart/form-data` upload without letting it choose
 * how much memory it costs.
 *
 * `request.formData()` reads the whole body before it returns, so a size check
 * on the parsed `File` is a check on memory already spent: a 1 GiB upload is
 * buffered and only then refused. This reader owns the body's stream and feeds
 * it to busboy one chunk at a time, and every limit is decided before the bytes
 * it governs are kept:
 *
 * - the wire total, counted here per chunk before the parser sees it, against
 *   the largest file this form accepts plus `MULTIPART_ENVELOPE_BYTES` — and,
 *   once the file's declared type has chosen its own cap, against that cap plus
 *   the same allowance;
 * - which parts may appear, decided from each part's headers before its first
 *   body byte: a name outside the form's list, a second part of the same name,
 *   or more parts than the form has are refused where they start;
 * - the file's cap, chosen from its declared type at the same moment, and each
 *   text field's byte cap, both counted per chunk before the chunk is kept;
 * - part headers, which busboy bounds itself (`MULTIPART_PART_HEADER_BYTES`).
 *
 * Every part arrives as a stream (`isPartAFile: () => true`), text fields
 * included, because busboy buffers a plain field whole and reports its
 * overflow only at the field's end. Busboy's own limits truncate and emit
 * events rather than stop; each of those events becomes the same refusal as
 * the check here that it backs up.
 *
 * Busboy has also stopped without saying so: up to 3.2.2, some malformed
 * framings left it neither finishing nor erroring, and it could swallow a
 * write's callback. 3.2.6 answers every framing known to do that, but every
 * wait on it is still bounded to the event loop's next turn, which is when a
 * working busboy has always answered, and silence is refused as malformed.
 *
 * A refusal cancels the body's stream without waiting (the rest of the body is
 * never pulled), destroys the parser and every part stream, and drops every
 * chunk kept so far. The route answers it with `Connection: close` when the
 * body was left unread (`unreadTail`), for the reason `bounded-body.ts` gives:
 * the leftover bytes would otherwise sit in front of the connection's next
 * request. A client still uploading when the server closes may see the
 * connection reset rather than the refusal.
 *
 * What this cannot bound is the same as for `readBoundedBody`: the chunk the
 * runtime already read when a limit was crossed, plus what busboy holds while
 * a part stream catches up (its high-water mark, one chunk at a time here
 * because a write is awaited before the next chunk is read).
 */

/** Room above the file for boundaries, part headers and the text fields. */
export const MULTIPART_ENVELOPE_BYTES = 64 * 1024;

/**
 * Busboy's cap on one part's header block. Past it the header bytes are
 * dropped rather than refused — busboy has no signal for it — so an oversized
 * header yields a cut name, which the form's list refuses, or no disposition,
 * which busboy skips as a part that still counts against the part and wire
 * limits. 4 KiB holds a Content-Disposition with a long non-ASCII filename.
 */
export const MULTIPART_PART_HEADER_BYTES = 4 * 1024;

/**
 * Header lines busboy parses per part: Content-Disposition, Content-Type and
 * Content-Transfer-Encoding are all a form part carries, with room to spare.
 */
const MULTIPART_PART_HEADER_PAIRS = 8;

export type MultipartUploadSpec<Field extends string> = {
  /** The one part that must be a file. */
  fileField: string;
  /** The text parts the form may carry, each with its UTF-8 byte cap. */
  textFields: Readonly<Record<Field, number>>;
  /** Every part counts, whatever its name and whether or not it is skipped. */
  maxParts: number;
  /** The largest file any accepted type may be. */
  maxFileBytes: number;
  /** The cap for a file of this declared type and name, or null to refuse it. */
  fileCapFor(part: { mimeType: string; filename: string }): number | null;
};

export type MultipartUploadRefusal =
  /**
   * No body, not `multipart/form-data`, a Content-Type outside RFC 2045's
   * grammar, or a boundary outside RFC 2046.
   */
  | "not_multipart"
  /** The body's stream failed: a client abort or a reset connection. */
  | "unreadable"
  /** The parser refused the bytes or went silent on them. */
  | "malformed"
  /** A name outside the form, a repeat, a nameless part or too many parts. */
  | "unexpected_part"
  /** No file part, or a file part that carries no filename. */
  | "missing_file"
  | "unsupported_type"
  | "field_too_large"
  | "too_large";

export type MultipartUploadRefused = {
  ok: false;
  reason: MultipartUploadRefusal;
  /** Whether reading stopped before the body ended. */
  unreadTail: boolean;
};

export type MultipartUpload<Field extends string> =
  | {
      ok: true;
      file: { bytes: Uint8Array; mimeType: string; filename: string };
      /** The text fields that were sent, decoded as UTF-8. */
      fields: Partial<Record<Field, string>>;
    }
  | MultipartUploadRefused;

type Admitted =
  | { kind: "file"; cap: number; filename: string }
  | { kind: "text"; cap: number; name: string };

/**
 * Reads `request` as the form `spec` describes, or refuses it.
 *
 * A declared Content-Length over the form's largest envelope is refused before
 * a byte is read and leaves the connection alive, as `parseJsonBody` does; a
 * declaration under it is only an optimization, and the bytes are counted as
 * they arrive whatever it said.
 */
export async function readMultipartUpload<Field extends string>(
  request: Request,
  spec: MultipartUploadSpec<Field>,
): Promise<MultipartUpload<Field>> {
  const routeLimit = spec.maxFileBytes + MULTIPART_ENVELOPE_BYTES;
  if (declaredLengthExceeds(request.headers, routeLimit)) {
    discardBody(request.body, routeLimit);
    return { ok: false, reason: "too_large", unreadTail: false };
  }

  const contentType = request.headers.get("content-type") ?? "";
  const boundary = formDataBoundary(contentType);
  const body = request.body;
  if (boundary === null || body === null) {
    return { ok: false, reason: "not_multipart", unreadTail: false };
  }

  let parser: BusboyInstance;
  try {
    parser = Busboy({
      headers: { "content-type": contentType },
      isPartAFile: () => true,
      limits: {
        parts: spec.maxParts,
        files: spec.maxParts,
        fileSize: spec.maxFileBytes,
        headerSize: MULTIPART_PART_HEADER_BYTES,
        headerPairs: MULTIPART_PART_HEADER_PAIRS,
      },
    });
  } catch {
    return { ok: false, reason: "not_multipart", unreadTail: false };
  }

  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    reader = body.getReader();
  } catch {
    parser.destroy();
    return { ok: false, reason: "unreadable", unreadTail: false };
  }

  // A Map rather than the spec's object, so "__proto__" or "constructor" can
  // never read as an allowed field.
  const textCaps = new Map<string, number>(Object.entries<number>(spec.textFields));
  const seen = new Set<string>();
  /** Part streams still receiving, with the chunks each has kept. */
  const open = new Map<BusboyFileStream, Uint8Array[]>();
  const fields: Partial<Record<Field, string>> = {};
  const utf8 = new TextDecoder();

  let file: {
    chunks: Uint8Array[];
    total: number;
    mimeType: string;
    filename: string;
  } | null = null;
  let wire = 0;
  let wireLimit = routeLimit;
  let streamDone = false;
  let refusal: MultipartUploadRefused | null = null;
  // A function rather than the variable: TypeScript keeps a narrowing across
  // the awaits below that the parser's callbacks can overturn.
  const refused = (): MultipartUploadRefused | null => refusal;
  const acceptedFile = () => file;

  let wake: () => void = ignore;
  const stopped = new Promise<void>((resolve) => (wake = resolve));
  const finished = new Promise<void>((resolve) =>
    parser.once("finish", () => resolve()),
  );

  function refuse(reason: MultipartUploadRefusal): void {
    if (refusal) return;
    refusal = { ok: false, reason, unreadTail: !streamDone };
    // Not awaited, as in `discardBody`: the source's cancel must not hold the
    // answer hostage, and a body that already errored has nothing to stop.
    if (!streamDone) {
      reader.cancel(new Error(`Upload refused: ${reason}.`)).catch(ignore);
    }
    parser.destroy();
    for (const [stream, chunks] of open) {
      chunks.length = 0;
      stream.destroy();
    }
    open.clear();
    if (file) file.chunks.length = 0;
    file = null;
    wake();
  }

  function admit(
    name: string | undefined,
    filename: string | undefined,
    mimeType: string,
  ): Admitted | MultipartUploadRefusal {
    if (name === undefined || seen.has(name)) return "unexpected_part";

    if (name === spec.fileField) {
      if (filename === undefined) return "missing_file";
      const typeCap = spec.fileCapFor({ mimeType, filename });
      if (typeCap === null) return "unsupported_type";
      const cap = Math.min(typeCap, spec.maxFileBytes);

      // The type now says how large this body can honestly be; bytes already
      // counted past that are refused here rather than at the next chunk.
      wireLimit = Math.min(wireLimit, cap + MULTIPART_ENVELOPE_BYTES);
      if (wire > wireLimit) return "too_large";

      seen.add(name);
      return { kind: "file", cap, filename };
    }

    const cap = textCaps.get(name);
    // A text field sent with a filename is a file where text was expected.
    if (cap === undefined || filename !== undefined) return "unexpected_part";
    seen.add(name);
    return { kind: "text", cap, name };
  }

  // Busboy calls a part with no Content-Type `text/plain`; the name and the
  // filename are undefined when the disposition does not carry them, whatever
  // its typings say.
  parser.on(
    "file",
    (
      name: string | undefined,
      stream: BusboyFileStream,
      filename: string | undefined,
      _encoding: string,
      mimeType: string,
    ) => {
      // Attached first and never removed: busboy emits a cut-short part's
      // error on the stream itself, and an unheard 'error' would throw out of
      // the parser.
      stream.on("error", () => refuse("malformed"));

      // The rest of a chunk is still parsed after a refusal made inside it.
      if (refused()) {
        stream.destroy();
        return;
      }

      const admitted = admit(name, filename, mimeType);
      if (typeof admitted === "string") {
        stream.destroy();
        refuse(admitted);
        return;
      }

      const overflow = admitted.kind === "file" ? "too_large" : "field_too_large";
      const chunks: Uint8Array[] = [];
      let total = 0;
      open.set(stream, chunks);

      // Busboy's `fileSize` backstop: it truncates and signals, and the signal
      // is turned into the refusal the count below would have made.
      stream.on("limit", () => refuse(overflow));
      stream.on("data", (chunk: Uint8Array) => {
        if (refused()) return;
        // Counted before it is kept: the crossing chunk is never pushed.
        if (chunk.byteLength > admitted.cap - total) {
          refuse(overflow);
          return;
        }
        total += chunk.byteLength;
        chunks.push(chunk);
      });
      stream.on("end", () => {
        if (refused()) return;
        open.delete(stream);
        if (admitted.kind === "file") {
          file = { chunks, total, mimeType, filename: admitted.filename };
        } else {
          fields[admitted.name as Field] = utf8.decode(joined(chunks, total));
        }
      });
    },
  );
  parser.on("partsLimit", () => refuse("unexpected_part"));
  parser.on("filesLimit", () => refuse("unexpected_part"));
  parser.on("error", () => refuse("malformed"));

  /** Resolves once busboy has taken the chunk, whatever the outcome. */
  function write(chunk: Buffer): Promise<void> {
    return new Promise((resolve) => {
      try {
        // A write error also reaches the parser's 'error' listener; the
        // callback only says this write is over.
        parser.write(chunk, () => resolve());
      } catch {
        refuse("malformed");
        resolve();
      }
    });
  }

  /**
   * Whether busboy answered `pending` — a write's callback, or its 'finish' —
   * before the event loop's next turn, or refused the upload meanwhile.
   *
   * Busboy parses synchronously and defers only through `process.nextTick`,
   * and every part stream here is drained by a synchronous 'data' listener
   * that never pauses it. So whatever busboy will ever say about a write it
   * says before the next check phase, backpressure included: a write over its
   * high-water marks is answered once its part stream has drained, which the
   * same ticks do. Silence past that turn is the parser having stopped — as
   * busboy up to 3.2.2 did after a delimiter lookalike or a delimiter inside a
   * header block, neither finishing nor erroring, and sometimes swallowing a
   * write's callback — and it is refused as malformed rather than awaited
   * forever. The source's pace never counts: this runs only while a chunk is
   * with the parser.
   */
  function answered(pending: Promise<void>): Promise<boolean> {
    return new Promise((resolve) => {
      const turn = setImmediate(() => resolve(false));
      void Promise.race([pending, stopped]).then(() => {
        clearImmediate(turn);
        resolve(true);
      });
    });
  }

  /** Writes a chunk and says whether busboy took it; refuses it if not. */
  async function feed(chunk: Buffer): Promise<boolean> {
    const took = await answered(write(chunk));
    if (!took) refuse("malformed");
    return !refused();
  }

  const closeAt = closeDelimiterScanner(boundary);
  let closed = false;
  // Busboy drops a part's last header line when a write ends on that line's
  // CR and the LF opens the next one: its header parser matches the blank
  // line across the seam and never appends the LF, so the line reads as a
  // bare CR and is discarded without a signal — a file loses its type, a field
  // its name. A trailing CR is therefore held back and written at the front
  // of the next chunk, so no write ends on a header line's CR (a write can
  // still end on a CR that follows another, which no well-formed header has).
  // It was counted on the wire when it arrived and is scanned for the close
  // delimiter only once it is written.
  let heldCr = false;

  for (;;) {
    let next: ReadableStreamReadResult<Uint8Array>;
    try {
      next = await reader.read();
    } catch {
      refuse("unreadable");
      break;
    }
    if (refused()) break;
    if (next.done) {
      streamDone = true;
      break;
    }

    const chunk = bufferOf(next.value);
    if (chunk === null) {
      refuse("unreadable");
      break;
    }

    // Counted before the parser sees it, and independently of any part: a
    // part busboy skips unread still costs its bytes here.
    if (chunk.byteLength > wireLimit - wire) {
      refuse("too_large");
      break;
    }
    wire += chunk.byteLength;

    // After the close delimiter the body is epilogue, which MIME says to
    // ignore. It is counted but never written: busboy ends its inner parser
    // once the form is complete, and a write after that is swallowed without
    // a callback, which would refuse a well-formed upload as a silent parser.
    if (closed) continue;

    let data: Buffer = heldCr ? Buffer.concat([CR, chunk]) : chunk;
    // Held before the scan, so the scanner sees each byte once and in order.
    // The close delimiter ends in dashes, never on the held CR.
    heldCr = data[data.byteLength - 1] === CR[0];
    if (heldCr) data = data.subarray(0, -1);
    const end = closeAt(data);
    if (end !== -1) {
      closed = true;
      heldCr = false;
      data = data.subarray(0, end);
    }
    if (data.byteLength === 0) continue;

    // One write in flight at a time, and the next chunk is read only once the
    // parser has taken this one and its part streams have seen it: a refusal
    // made inside it always lands before the source is asked for more.
    if (!(await feed(data))) break;
  }

  // A CR still held when the body ends belongs to no close delimiter; it is
  // written so the parser judges the body it was sent.
  if (!refused() && heldCr && !closed) await feed(CR);

  if (!refused()) {
    parser.end();
    if (!(await answered(finished))) refuse("malformed");
  }

  const done = refused();
  if (done) return done;

  const accepted = acceptedFile();
  if (accepted === null) {
    parser.destroy();
    return { ok: false, reason: "missing_file", unreadTail: false };
  }

  // The service's byte array is allocated here, once, from a file that every
  // limit has already accepted.
  const bytes = joined(accepted.chunks, accepted.total);
  accepted.chunks.length = 0;
  parser.destroy();

  return {
    ok: true,
    file: { bytes, mimeType: accepted.mimeType, filename: accepted.filename },
    fields,
  };
}

const GENERIC_MESSAGES: Record<MultipartUploadRefusal, string> = {
  not_multipart: "That request is not a file upload.",
  unreadable: "That request is not a file upload.",
  malformed: "That request is not a file upload.",
  unexpected_part: "The upload carries a part this endpoint does not accept.",
  missing_file: "The upload is missing its file.",
  unsupported_type: "That file type is not one this endpoint accepts.",
  field_too_large: "A field in the upload is longer than this endpoint accepts.",
  too_large: "Request body is too large.",
};

/**
 * The response for a refused upload: the route's own words where it has them,
 * the generic envelope otherwise, and `Connection: close` whenever the body
 * was left unread.
 */
export function uploadRefusalResponse(
  refusal: MultipartUploadRefused,
  own: (reason: MultipartUploadRefusal) => NextResponse | undefined,
): NextResponse {
  const response =
    own(refusal.reason) ??
    apiError(
      refusal.reason === "too_large" ? "payload_too_large" : "bad_request",
      GENERIC_MESSAGES[refusal.reason],
    );
  if (refusal.unreadTail) response.headers.set("Connection", "close");
  return response;
}

/**
 * The boundary of a `multipart/form-data` Content-Type, or null.
 *
 * The close-delimiter scan below must look for the boundary busboy splits on,
 * and busboy reads parameters loosely: it drops whitespace outside quotes (so
 * `boundary=Xy Z` splits on `XyZ`, and `bound ary=` is a boundary key), takes
 * the first `boundary` it meets, decodes `key*` values and backslash escapes,
 * and ignores whatever follows a closing quote. Rather than imitate that, the
 * header is held to RFC 2045's grammar — `type/subtype *(; key=value)`, a
 * value a token or a plain quoted string, with optional whitespace only
 * around the punctuation — which every reading agrees on, and to exactly one
 * `boundary` of RFC 2046's own characters: 1–70, no trailing space, and only
 * token characters when unquoted, so a space or a tspecial must be quoted.
 * Every browser and HTTP client sends such a header; anything else is refused
 * before a byte is read. The value is the whole header: the Fetch headers it
 * comes from already stripped its surrounding whitespace and cannot hold a CR,
 * LF or NUL, and busboy is handed the same string.
 */
function formDataBoundary(contentType: string): string | null {
  const type = /^multipart\/form-data[ \t]*/i.exec(contentType);
  if (type === null) return null;

  let boundary: string | null = null;
  let rest = contentType.slice(type[0].length);
  while (rest !== "" && !/^;[ \t]*$/.test(rest)) {
    const param = CONTENT_TYPE_PARAM.exec(rest);
    if (param === null) return null;
    rest = rest.slice(param[0].length);

    const [, key = "", token, quoted] = param;
    if (key.toLowerCase() !== "boundary") continue;
    if (boundary !== null) return null;
    boundary = token ?? quoted ?? "";
  }

  return boundary !== null && RFC_2046_BOUNDARY.test(boundary) ? boundary : null;
}

/**
 * One `; key=value` of a Content-Type: the key an RFC 2045 token without `*`
 * (RFC 2231's encoded form, which busboy decodes), the value a token — no
 * space, control or tspecial — (group 2) or a quoted string with no escapes or
 * quotes inside it (group 3), printable ASCII only.
 */
const CONTENT_TYPE_PARAM =
  /^;[ \t]*([!#$%&'+.^_`|~0-9A-Za-z-]+)[ \t]*=[ \t]*(?:([!#$%&'*+.^_`|~0-9A-Za-z-]+)|"([\t\x20\x21\x23-\x5b\x5d-\x7e]*)")[ \t]*/;

/** RFC 2046: `0*69<bchars> bcharsnospace`, where bchars adds the space. */
const RFC_2046_BOUNDARY = /^[0-9A-Za-z'()+_,./:=? -]{0,69}[0-9A-Za-z'()+_,./:=?-]$/;

const CR = Buffer.from("\r", "latin1");

/**
 * Finds where the close delimiter (`CRLF--boundary--`) ends, across chunks.
 *
 * The parser reads the body as though it began with a CRLF, so a form with no
 * parts closes on its first bytes; the carry starts with one for the same
 * reason. A boundary cannot contain CR or LF, so the delimiter cannot overlap
 * itself. On a well-formed body its first occurrence is where busboy completes
 * the form, and nothing after it may be written (see the pump). The scan says
 * nothing about a malformed body: busboy ends a part at a lookalike or cuts
 * off a header block at a delimiter on its own, and any silence from it is
 * caught by the pump's deadline, not here. Returns the index just past it in
 * `chunk`, or -1.
 */
function closeDelimiterScanner(boundary: string): (chunk: Buffer) => number {
  const needle = Buffer.from(`\r\n--${boundary}--`, "latin1");
  const keep = needle.length - 1;
  let carry = Buffer.from("\r\n", "latin1");

  return (chunk) => {
    const seam = Buffer.concat([carry, chunk.subarray(0, keep)]);
    const atSeam = seam.indexOf(needle);
    if (atSeam !== -1) return atSeam + needle.length - carry.length;

    const inside = chunk.indexOf(needle);
    if (inside !== -1) return inside + needle.length;

    carry =
      chunk.byteLength >= keep
        ? Buffer.from(chunk.subarray(chunk.byteLength - keep))
        : Buffer.concat([carry, chunk]).subarray(-keep);
    return -1;
  };
}

/**
 * The chunk as a Buffer view, or null when it is not bytes. `isView` rather
 * than `instanceof`, as in `readBoundedBody`: the body stream may come from
 * another realm. Rewrapping is a view, not a copy.
 */
function bufferOf(value: unknown): Buffer | null {
  if (!ArrayBuffer.isView(value)) return null;
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
}

function joined(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function ignore(): void {}
