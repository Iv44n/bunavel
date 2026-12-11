type Read = { done: true; value?: undefined } | { done: false; value: Uint8Array };

const IDLE: unique symbol = Symbol('idle');

/** A body read to its end, or the response to send as it was (a stream, or too large). */
export type WholeOrNot = { whole: true; bytes: Uint8Array } | { whole: false; response: Response };

/**
 * Reads a response's body while its chunks are ready without waiting on I/O or timers, up to
 * `limit` bytes. A body held in memory (a string, JSON, bytes) comes out whole within
 * microtasks. One that would make the response wait (a generator, a file read, SSE), or that
 * goes past `limit`, is handed back untouched in a new Response: the chunks read so far
 * first, then the rest of the stream, at the client's pace.
 */
export async function readWhole(res: Response, limit: number): Promise<WholeOrNot> {
  const body = res.body;

  if (body === null) return { whole: true, bytes: new Uint8Array(0) };

  const reader = body.getReader();
  const head: Uint8Array[] = [];
  let size = 0;
  let tick: Promise<typeof IDLE> | undefined;

  for (;;) {
    const next = reader.read() as Promise<Read>;
    let r: Read | typeof IDLE;

    if (Bun.peek.status(next) === 'fulfilled') r = Bun.peek(next) as Read;
    else {
      tick ??= new Promise((resolve) => setImmediate(resolve, IDLE));
      r = await Promise.race([next, tick]);

      if (r === IDLE) return { whole: false, response: rebuilt(res, head, reader, next) };
    }

    if (r.done) return { whole: true, bytes: concat(head, size) };

    head.push(r.value);
    size += r.value.byteLength;

    if (size > limit) return { whole: false, response: rebuilt(res, head, reader, undefined) };
  }
}

function rebuilt(
  res: Response,
  head: Uint8Array[],
  reader: { read(): Promise<unknown>; cancel(reason?: unknown): Promise<void> },
  pending: Promise<Read> | undefined,
): Response {
  let held = pending;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (head.length > 0) return controller.enqueue(head.shift()!);

      const r = await (held ?? (reader.read() as Promise<Read>));

      held = undefined;

      if (r.done) controller.close();
      else controller.enqueue(r.value);
    },
    cancel: (reason) => reader.cancel(reason),
  });

  return new Response(stream, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

function concat(chunks: Uint8Array[], size: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;

  const out = new Uint8Array(size);
  let at = 0;

  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }

  return out;
}
