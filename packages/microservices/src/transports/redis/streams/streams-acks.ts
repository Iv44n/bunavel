import type { RedisClient } from 'bun';
import { ackEntry } from './streams-keys';

/** The entries of one stream waiting to be acked, and the promise of their ack. */
interface Batch {
  ids: string[];
  done: PromiseWithResolvers<unknown>;
}

/**
 * Acks a server's handled entries in batches: those done in one turn of the event loop go in
 * one XACK (or XACKDEL) per stream, rather than a command each.
 */
export class StreamAcks {
  private batches = new Map<string, Batch>();
  private scheduled = false;

  constructor(
    private readonly client: () => RedisClient | undefined,
    private readonly group: string,
    private readonly ackDel: () => boolean,
  ) {}

  /** Acks entry `id` of `key`: resolves with its batch's ack. */
  ack(key: string, id: string): Promise<unknown> {
    let batch = this.batches.get(key);

    if (!batch) {
      batch = { ids: [], done: Promise.withResolvers() };
      this.batches.set(key, batch);
    }

    batch.ids.push(id);

    if (!this.scheduled) {
      this.scheduled = true;
      setImmediate(() => this.flush());
    }

    return batch.done.promise;
  }

  private flush(): void {
    this.scheduled = false;
    const batches = this.batches;

    this.batches = new Map();
    const client = this.client();

    for (const [key, { ids, done }] of batches) {
      if (!client) {
        done.resolve(undefined);
        continue;
      }

      ackEntry(client, this.ackDel(), key, this.group, ...ids).then(done.resolve, done.reject);
    }
  }
}
