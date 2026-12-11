import type { StreamCompressor } from './encoders';

/** A body read to the end: it was all in memory (a string, JSON, bytes, a small Blob). */
export type WholeBody = { whole: true; bytes: Uint8Array };
type Read = { done: true; value?: undefined } | { done: false; value: Uint8Array };
/** The part of a stream reader this needs. */
export interface ChunkReader {
  read(): Promise<Read>;
  cancel(reason?: unknown): Promise<void>;
}
/** A body still arriving: what was read so far, and the reader for the rest. */
export type StreamingBody = { whole: false; head: Uint8Array[]; reader: ChunkReader };

const IDLE: unique symbol = Symbol('idle');

/** Bytes readBody() takes in before treating a body as a stream (see readBody). @internal */
export const WHOLE_LIMIT = 256 * 1024;
/** Bytes written to a compressor with nothing out yet, before it's flushed. */
const FLUSH_AFTER = 64 * 1024;

/**
 * Reads `body` for as long as its chunks are ready without waiting on I/O or timers, up to
 * `limit` bytes: a body Bun holds in memory comes out whole within microtasks, before the next
 * event-loop turn. One that would make the response wait (a stream from a generator, a file
 * read, SSE), or that is still going at `limit` (a stream that's always ready, maybe endless),
 * is handed back as it stands, so it can be compressed as it arrives, at the client's pace.
 * Response doesn't say which kind its body is, and asking for the whole of it (bytes(),
 * blob()) would block a stream.
 * @internal
 */
export async function readBody(
  body: ReadableStream<Uint8Array>,
  limit = WHOLE_LIMIT,
): Promise<WholeBody | StreamingBody> {
  const reader: ChunkReader = body.getReader() as ChunkReader;
  const head: Uint8Array[] = [];
  let size = 0;
  let tick: Promise<typeof IDLE> | undefined;

  for (;;) {
    if (size >= limit) return { whole: false, head, reader };

    const next = reader.read();
    let r: Read | typeof IDLE;

    if (Bun.peek.status(next) === 'fulfilled') r = Bun.peek(next) as Read;
    else {
      tick ??= new Promise((resolve) => setImmediate(resolve, IDLE));
      r = await Promise.race([next, tick]);

      if (r === IDLE) {
        // The pending read's chunk mustn't be lost: the stream body starts with it.
        return { whole: false, head, reader: pending(reader, next) };
      }
    }

    if (r.done) return { whole: true, bytes: concat(head) };

    head.push(r.value);
    size += r.value.byteLength;
  }
}

/** `reader`, with `first` (a read already started) answering its next read(). */
function pending(reader: ChunkReader, first: Promise<Read>): ChunkReader {
  let held: Promise<Read> | undefined = first;

  return {
    read: () => {
      const out = held ?? reader.read();

      held = undefined;

      return out;
    },
    cancel: (reason?: unknown) => reader.cancel(reason),
  };
}

function concat(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;

  let size = 0;

  for (const c of chunks) size += c.byteLength;

  const out = new Uint8Array(size);
  let at = 0;

  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }

  return out;
}

/**
 * The compressed form of a streaming body. Chunks that arrive back to back are compressed
 * together; whenever the source has nothing more ready, the compressor is flushed, so what
 * was written so far reaches the client (an SSE event, a progress line) instead of waiting
 * in the compressor for the end. It's also flushed after 64 KiB that produced no output, so a
 * very compressible stream that's always ready still sends early. Pulls follow the client:
 * nothing is read ahead of it, so memory stays bounded whatever the source.
 * @internal
 */
export function compressedStream(
  body: StreamingBody,
  z: StreamCompressor,
): ReadableStream<Uint8Array> {
  const { reader } = body;
  const head = body.head.slice();
  let out: Uint8Array[] = [];
  let ending = false;
  let ended = false;
  let failed: unknown;
  let waiting: (() => void) | undefined;

  const wake = () => {
    const resolve = waiting;

    waiting = undefined;
    resolve?.();
  };

  z.on('data', (chunk: Uint8Array) => {
    out.push(chunk);
    wake();
  });
  z.on('end', () => {
    ended = true;
    wake();
  });
  z.on('error', (error: unknown) => {
    failed = error;
    wake();
  });
  let dirty = false;
  /** Bytes written since the compressor last produced output. */
  let unflushed = 0;
  const flushed = () =>
    new Promise<void>((resolve) => {
      dirty = false;
      unflushed = 0;
      z.flush(() => resolve());
    });

  const written = async (chunk: Uint8Array) => {
    dirty = true;
    unflushed += chunk.byteLength;
    await new Promise<void>((resolve, reject) =>
      z.write(chunk, (error) => (error ? reject(error) : resolve())),
    );

    if (out.length > 0) unflushed = 0;
    else if (unflushed >= FLUSH_AFTER) await flushed();
  };

  const starved = () => out.length === 0 && !ended && failed === undefined;
  /** The source's read in progress, kept across pulls when a flush answered the last one. */
  let inflight: Promise<Read> | undefined;

  /** Feeds the compressor until it has output for the client, or the source ends. */
  const feed = async (): Promise<void> => {
    // (A function: `ended` and `failed` are set by the compressor's events, between awaits.)
    while (starved()) {
      if (ending) {
        // The compressor is finishing: wait for its last output.
        await new Promise<void>((resolve) => (waiting = resolve));
        continue;
      }

      if (head.length > 0) {
        await written(head.shift()!);
        continue;
      }

      if (inflight === undefined) {
        inflight = reader.read();
        // Kept across pulls: if the stream is cancelled meanwhile, its rejection has no reader.
        inflight.catch(() => {});
      }

      const next = inflight;

      if (dirty && Bun.peek.status(next) !== 'fulfilled') {
        // The source is about to wait: send what the compressor holds first.
        await flushed();

        if (out.length > 0) return;
      }

      const r = await next;

      inflight = undefined;

      if (r.done) {
        ending = true;
        z.end();
        continue;
      }

      await written(r.value);
    }
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (out.length === 0) {
        try {
          await feed();
        } catch (error) {
          // The source failed: the client sees the stream error, and the compressor is freed.
          z.destroy();
          throw error;
        }
      }

      if (failed !== undefined) {
        // The compressor failed: free it and stop the source too.
        z.destroy();
        reader.cancel(failed).catch(() => {});

        return controller.error(failed);
      }

      for (const chunk of out) controller.enqueue(chunk);

      out = [];

      if (ended) controller.close();
    },
    cancel(reason) {
      z.destroy();

      return reader.cancel(reason);
    },
  });
}
