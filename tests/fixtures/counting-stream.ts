/**
 * A request body that reports how far it was read.
 *
 * `highWaterMark: 0` means the stream never pulls ahead of its reader, so
 * `pulls` is exactly the number of chunks the consumer asked for (plus one for
 * the pull that closes it). A consumer that drains the body shows every pull; a
 * consumer that stops shows only the pulls it made, and `cancelReason` shows
 * whether it also told the source to stop sending.
 *
 * `failAt` makes the pull with that index error the stream instead of
 * enqueueing, which is how an undici body behaves when the socket resets or the
 * client aborts mid-upload.
 */
export function countingStream(
  chunks: readonly Uint8Array[],
  options: { failAt?: number; failWith?: unknown } = {},
) {
  const state = {
    pulls: 0,
    cancelled: false,
    cancelReason: undefined as unknown,
  };
  let index = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        state.pulls += 1;
        if (options.failAt === index) {
          controller.error(options.failWith ?? new Error("connection reset"));
          return;
        }
        const chunk = chunks[index];
        index += 1;
        if (chunk) controller.enqueue(chunk);
        else controller.close();
      },
      cancel(reason) {
        state.cancelled = true;
        state.cancelReason = reason;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, state };
}

/** The UTF-8 bytes of `text`, cut into chunks of at most `size` bytes. */
export function utf8Chunks(text: string, size: number): Uint8Array[] {
  const bytes = new TextEncoder().encode(text);
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += size) {
    chunks.push(bytes.slice(offset, offset + size));
  }
  return chunks;
}

/**
 * A POST whose body is `stream`, with no Content-Length unless one is given.
 *
 * `duplex: "half"` is required by undici for a stream body and is missing from
 * the DOM lib's RequestInit, hence the widened type.
 */
export function streamedRequest(
  stream: ReadableStream<Uint8Array>,
  headers: Record<string, string> = {},
  url = "http://localhost/api/test",
): Request {
  const init: RequestInit & { duplex: "half" } = {
    method: "POST",
    headers,
    body: stream,
    duplex: "half",
  };
  return new Request(url, init);
}

/** Lets queued microtasks and a macrotask run, so a stray pull would have landed. */
export function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}
