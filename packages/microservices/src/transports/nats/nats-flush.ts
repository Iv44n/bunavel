import type { NatsConnection } from './nats-connection';

/** Characters published between two flushes, beyond which publishers wait for one. */
const FLUSH_EVERY = 1024 * 1024;

/**
 * nats.js buffers what is published without limit. A publisher that doesn't wait for a
 * flush after each message counts what it sent here: once about 1 MiB went out since the
 * last flush, it gets a flush to wait for, shared by every publisher until it settles, so a
 * flood goes at the pace of the connection.
 */
export class FlushPacer {
  private unflushed = 0;
  private flushing: { nc: NatsConnection; done: Promise<void> } | undefined;

  /** Counts `length` characters sent on `nc`; returns the flush to wait for, if one is due. */
  sent(nc: NatsConnection, length: number): Promise<void> | undefined {
    this.unflushed += length;

    if (this.flushing?.nc === nc) return this.flushing.done;

    if (this.unflushed < FLUSH_EVERY) return undefined;

    this.unflushed = 0;
    const flushing = { nc, done: nc.flush() };

    const clear = () => {
      if (this.flushing === flushing) this.flushing = undefined;
    };

    flushing.done.then(clear, clear);
    this.flushing = flushing;

    return flushing.done;
  }
}

/**
 * What a client's event waits for once published. Confirmed (`confirm: true`): a flush, so the
 * NATS server has it. The PING goes out on a microtask, so events published before then (in
 * the same burst, or by callers resumed together) share it and one round trip; a failed
 * flush rejects every event sharing it. Unconfirmed (the default): nothing, until the pacer
 * says a flush is due. A flush the connection's close leaves unanswered fails with abort()'s error.
 */
export class EventFlushes {
  private batch: { nc: NatsConnection; flushed: Promise<void> } | undefined;
  private readonly pacer = new FlushPacer();
  private paced: { done: Promise<void>; raced: Promise<void> } | undefined;
  private aborted = this.abortable();

  constructor(readonly confirm: boolean) {}

  /** Called after publishing `length` characters on `nc`. */
  after(nc: NatsConnection, length: number): Promise<void> | undefined {
    if (!this.confirm) {
      const done = this.pacer.sent(nc, length);

      if (!done) return undefined;

      if (this.paced?.done !== done) this.paced = { done, raced: this.race(done) };

      return this.paced.raced;
    }

    if (this.batch?.nc === nc) return this.batch.flushed;

    const batch = {
      nc,
      flushed: this.race(
        Promise.resolve().then(() => {
          // Events published from here on need a PING of their own.
          if (this.batch === batch) this.batch = undefined;

          return nc.flush();
        }),
      ),
    };

    this.batch = batch;

    return batch.flushed;
  }

  /** Fails every flush waited for now (the connection closed: none will be answered). */
  abort(error: Error): void {
    const { reject } = this.aborted;

    this.aborted = this.abortable();
    this.batch = undefined;
    this.paced = undefined;
    reject(error);
  }

  private race(flush: Promise<void>): Promise<void> {
    return Promise.race([flush, this.aborted.promise]);
  }

  private abortable() {
    const aborted = Promise.withResolvers<never>();

    aborted.promise.catch(() => {});

    return aborted;
  }
}
