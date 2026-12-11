/*
 * amqplib queues each channel's frames and a muxer copies them to the socket on a later tick,
 * one `socket.write()` per frame (or per small message). On Bun each of those writes is its own
 * write syscall, which made socket writes the largest cost of a busy connection.
 *
 * The muxer's pass is synchronous, so the socket is corked for it: the pass's first frame goes
 * out at once (the broker can start on it, which keeps flows that wait on each publisher
 * confirm, like a streamed reply, as fast as before), and the rest of the pass leaves as one
 * write on uncork. Nothing is held across ticks: ordering, write callbacks and backpressure
 * stay the stream's own (the muxer still stops on `write()` returning false and resumes on
 * `drain`). Heartbeats are written outside the muxer and are left as they are. On a destroyed
 * or ended socket the pass doesn't run at all, which also spares amqplib a write after end.
 *
 * Written against amqplib 2.4.x `lib/mux.js`, and relies on its private members:
 * `ChannelModel.connection.muxer`, `Mux#_readIncoming` dispatched through `this` (so an own
 * property replaces it), and `this.out` read at the start of the pass. When they don't match
 * (or the pass is an async function) the connection is left alone: the worst case is "not
 * batched".
 */
import type { ConnectionManager } from './rmq-package';

interface Writes {
  write(chunk: Uint8Array): boolean;
}

/** The socket (net or TLS) under an amqplib connection. */
interface CorkableStream extends Writes {
  destroyed: boolean;
  writableEnded: boolean;
  cork(): void;
  uncork(): void;
}

/** The muxer amqplib keeps per connection (`lib/mux.js`): its pass writes only to `out`. */
interface Muxer {
  out: Writes;
  _readIncoming(): void;
}

const BATCHED = Symbol('bunavel.rmq.batched');

type Batchable = Muxer & { [BATCHED]?: true };

/** The connection's muxer, when amqplib's internals have the shape this was written against. */
function muxerOf(model: unknown): Batchable | undefined {
  const muxer = (model as { connection?: { muxer?: Batchable } } | undefined)?.connection?.muxer;
  const out = muxer?.out as Partial<CorkableStream> | undefined;

  if (
    typeof muxer?._readIncoming !== 'function' ||
    // An async pass could write after it returns, past the uncork.
    muxer._readIncoming.constructor.name !== 'Function' ||
    typeof out?.write !== 'function' ||
    typeof out.cork !== 'function' ||
    typeof out.uncork !== 'function'
  )
    return undefined;

  return muxer;
}

/**
 * Batch the socket writes of one amqplib connection (a ChannelModel, as `amqp.connect()` and
 * amqp-connection-manager's `connect` event give it). Returns false when its internals aren't
 * the expected shape, and leaves it untouched.
 */
export function batchConnectionWrites(model: unknown): boolean {
  const muxer = muxerOf(model);

  if (!muxer) return false;

  if (muxer[BATCHED]) return true;

  // The socket the muxer was made with (it never changes).
  const out = muxer.out as CorkableStream;
  let corked = false;
  let inPass = false;
  // What the muxer writes to during a pass: the socket, corked after the pass's first frame.
  // A write after the pass returned (inPass false) goes straight out, never corked.
  const standIn: Writes = {
    write(chunk) {
      const room = out.write(chunk);

      if (inPass && !corked) {
        corked = true;
        out.cork();
      }

      return room;
    },
  };
  const readIncoming = muxer._readIncoming;

  muxer._readIncoming = function batchedReadIncoming(this: Batchable) {
    if (out.destroyed || out.writableEnded) return;

    this.out = standIn;
    inPass = true;

    try {
      readIncoming.call(this);
    } finally {
      inPass = false;
      this.out = out;

      if (corked) {
        corked = false;
        out.uncork();
      }
    }
  };

  muxer[BATCHED] = true;

  return true;
}

/** Whether batchConnectionWrites() has been applied to this connection. */
export function isBatched(model: unknown): boolean {
  return muxerOf(model)?.[BATCHED] === true;
}

/**
 * Batch every connection the manager opens: the first, and each one after a reconnect.
 * `unbatched` is called once, the first time a connection can't be batched.
 */
export function batchManagerWrites(manager: ConnectionManager, unbatched?: () => void): void {
  let told = false;

  const apply = (connection: unknown) => {
    if (batchConnectionWrites(connection) || told) return;

    told = true;
    unbatched?.();
  };

  manager.on('connect', ({ connection }) => apply(connection));

  if (manager.connection) apply(manager.connection);
}
