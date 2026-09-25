import "server-only";

/**
 * Reading an untrusted request body without letting it choose how much memory
 * it costs.
 *
 * `request.text()`, `request.json()` and `arrayBuffer()` all read to the end of
 * the stream before returning, so a size check after them is a check on memory
 * already spent: a 1 GiB body is buffered, decoded to a string and only then
 * refused. This reader counts each chunk's bytes before it keeps the chunk,
 * stops at the first one that would cross the limit, and cancels the stream so
 * the runtime stops pulling the rest off the socket.
 *
 * What that bounds, precisely: the bytes this module retains or copies never
 * exceed `maxBytes`, and no chunk after the crossing one is requested. What it
 * cannot bound: the chunk that crosses was already allocated by the runtime
 * before `read()` handed it over — that is the one allocation an application
 * reader has no say in, and its size is whatever the runtime chose to read at
 * once (the socket's high-water mark, not the caller's limit). A cap in front of
 * the app, such as the reverse proxy's, is the only thing that bounds that.
 *
 * What it does to the connection, which a reader cannot hide: cancelling
 * leaves the rest of the body unread on the socket. The caller answers with
 * `Connection: close` so the server ends that connection after its 413 instead
 * of keeping it alive for a next request that would hang behind the leftovers.
 * A client that is still uploading when the server closes may see a reset or a
 * broken pipe rather than the 413, depending on whether it reads the response
 * before its next write fails.
 */

export type BoundedBody =
  { ok: true; bytes: Uint8Array } | { ok: false; reason: "too_large" | "unreadable" };

/**
 * Whether the declared Content-Length already exceeds `maxBytes`.
 *
 * An optimization, never authority: a body that declares too much is refused
 * without reading it, but a body that declares little is still counted as it
 * arrives, because the header is caller-supplied. Anything but a plain decimal
 * integer is treated as saying nothing, rather than as zero or as too large —
 * `Number()` would read "" as 0 and "0x10" as 16.
 */
export function declaredLengthExceeds(headers: Headers, maxBytes: number): boolean {
  const declared = headers.get("content-length")?.trim();
  if (!declared || !/^\d+$/.test(declared)) return false;
  return Number(declared) > maxBytes;
}

/**
 * Cancels a stream the caller will not read, without waiting for it.
 *
 * This releases the application's side only. Under Node's HTTP server a body
 * refused by its declared length is still read off the socket and thrown away
 * after the response, so that the kept-alive connection can carry the next
 * request: memory stays flat, but the declared bytes still cost bandwidth and
 * CPU until they end. Only a cap in front of the app stops them arriving.
 *
 * Not awaited: cancellation is the source's business, and a source that never
 * settles its cancel must not hold the response hostage. The rejection is
 * swallowed because a body that errored or is already closed has nothing left
 * to stop, and an unhandled rejection would be noise about a request that was
 * already answered.
 */
export function discardBody(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): void {
  if (!body || body.locked) return;
  body.cancel(tooLargeReason(maxBytes)).catch(ignoreCancelFailure);
}

/**
 * Reads `body` to the end, or to the first chunk that would pass `maxBytes`.
 *
 * An absent body is an empty one. A stream that errors — a reset socket, a
 * client that aborted mid-upload — is `unreadable`, which the caller answers
 * the way it answered a failed `request.text()`. A chunk that is not a byte
 * view is also `unreadable`: a Request body is always bytes, and anything else
 * means the stream is not one this reader understands.
 *
 * Accepted chunks are kept as the views the runtime handed over and joined once
 * at the end, so the retained total is exactly the counted total and a body is
 * copied once, not once per chunk.
 */
export async function readBoundedBody(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<BoundedBody> {
  if (!body) return { ok: true, bytes: new Uint8Array(0) };

  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    reader = body.getReader();
  } catch {
    // Already locked or consumed by someone else; there is nothing to read.
    return { ok: false, reason: "unreadable" };
  }

  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    let next: ReadableStreamReadResult<Uint8Array>;
    try {
      next = await reader.read();
    } catch {
      return { ok: false, reason: "unreadable" };
    }
    if (next.done) break;

    // `isView` rather than `instanceof Uint8Array`: the runtime's body stream
    // may come from another realm, and a false "not bytes" there would turn
    // every JSON request into a 400. Rewrapping is a view, not a copy.
    const value: unknown = next.value;
    if (!ArrayBuffer.isView(value)) {
      reader
        .cancel(new TypeError("Request body chunk is not bytes."))
        .catch(ignoreCancelFailure);
      return { ok: false, reason: "unreadable" };
    }
    const chunk =
      value instanceof Uint8Array
        ? value
        : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);

    // Counted before it is kept: the crossing chunk is never pushed, copied or
    // decoded, and the reader stops asking for more.
    if (chunk.byteLength > maxBytes - total) {
      reader.cancel(tooLargeReason(maxBytes)).catch(ignoreCancelFailure);
      return { ok: false, reason: "too_large" };
    }

    total += chunk.byteLength;
    if (chunk.byteLength > 0) chunks.push(chunk);
  }

  if (chunks.length === 1 && chunks[0]) return { ok: true, bytes: chunks[0] };

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

/** See `discardBody`: the stream is abandoned whether or not its cancel settles. */
function ignoreCancelFailure(): void {}

function tooLargeReason(maxBytes: number): RangeError {
  return new RangeError(`Request body exceeded ${maxBytes} bytes.`);
}
