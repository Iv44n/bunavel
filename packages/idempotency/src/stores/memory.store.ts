import type {
  ClaimResult,
  IdempotencyRecord,
  IdempotencyStore,
  IdempotencyStoreFactory,
  StoredResponse,
} from '../interfaces/store.interface';

interface Entry {
  key: string;
  record: IdempotencyRecord;
  token: string;
  expiresAt: number;
  /** Bytes it holds (body, headers, key), toward maxBytes. */
  bytes: number;
  /** Read since eviction last passed it (a second chance, so recently used keys stay). */
  used: boolean;
}

const DROPPED: IdempotencyRecord = { state: 'pending', fingerprint: '' };

export interface MemoryIdempotencyStoreOptions {
  /** Finished responses kept at most; past it the least recently used goes (approximately). Default 10,000. */
  maxKeys?: number;
  /** Bytes of finished responses kept at most, the same way. Default 64 MiB. */
  maxBytes?: number;
  /** How often expired keys are swept, in ms. Default 60 s. */
  sweepInterval?: number;
}

/**
 * Keys in this process's memory: for one instance, tests and development. Pending claims are
 * never evicted (dropping one would let a duplicate run); finished responses go roughly least recently
 * used first past `maxKeys` or `maxBytes`. Expired keys are swept on a timer (unref'd).
 */
export class MemoryIdempotencyStore implements IdempotencyStore {
  /** Finished responses, by key. */
  private readonly done = new Map<string, Entry>();
  private readonly pending = new Map<string, Entry>();
  /**
   * Finished responses, oldest written (or passed over by eviction) first, from `head` on:
   * a queue kept beside the Map, because evicting from the front of a large Map (and
   * re-adding passed-over keys at its back) makes each operation slower as the Map grows.
   * Entries dropped some other way (expired, swept) stay until passed or compacted.
   */
  private order: Array<Entry | undefined> = [];
  private head = 0;
  private readonly maxKeys: number;
  private readonly maxBytes: number;
  private bytes = 0;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: MemoryIdempotencyStoreOptions = {}) {
    this.maxKeys = options.maxKeys ?? 10_000;
    this.maxBytes = options.maxBytes ?? 64 * 1024 * 1024;

    if (!Number.isInteger(this.maxKeys) || this.maxKeys < 1)
      throw new TypeError('memoryStore: maxKeys must be an integer >= 1');

    if (!Number.isInteger(this.maxBytes) || this.maxBytes < 1)
      throw new TypeError('memoryStore: maxBytes must be an integer >= 1');

    const every = options.sweepInterval ?? 60_000;

    if (every > 0) {
      this.timer = setInterval(() => this.sweep(), every);
      this.timer.unref?.();
    }
  }

  /** Keys held now (pending and finished), expired ones included until they're swept. */
  get size(): number {
    return this.done.size + this.pending.size;
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Drops expired keys. */
  sweep(now = Date.now()): void {
    for (const [k, e] of this.pending) if (e.expiresAt <= now) this.pending.delete(k);

    for (const [k, e] of this.done) if (e.expiresAt <= now) this.drop(k, e);

    this.compact();
  }

  async claim(key: string, fingerprint: string, lockMs: number): Promise<ClaimResult> {
    const live = this.live(key);

    if (live) return { claimed: false, record: live.record };

    const token = crypto.randomUUID();

    this.pending.set(key, {
      key,
      record: { state: 'pending', fingerprint },
      token,
      expiresAt: Date.now() + lockMs,
      bytes: 0,
      used: false,
    });

    return { claimed: true, token };
  }

  async get(key: string): Promise<IdempotencyRecord | undefined> {
    return this.live(key)?.record;
  }

  async complete(
    key: string,
    token: string,
    response: StoredResponse,
    ttl: number,
  ): Promise<boolean> {
    const e = this.held(key, token);

    if (!e) return false;

    this.pending.delete(key);
    let bytes = key.length + response.body.byteLength;

    for (const [n, v] of response.headers) bytes += n.length + v.length;

    const old = this.done.get(key);

    if (old !== undefined) this.drop(key, old);

    const entry: Entry = {
      key,
      record: { state: 'done', fingerprint: e.record.fingerprint, response },
      token,
      expiresAt: Date.now() + ttl,
      bytes,
      used: false,
    };

    this.done.set(key, entry);
    this.order.push(entry);
    this.bytes += bytes;
    this.evict(entry);
    this.compact();

    return true;
  }

  async release(key: string, token: string): Promise<boolean> {
    if (!this.held(key, token)) return false;

    return this.pending.delete(key);
  }

  async renew(key: string, token: string, lockMs: number): Promise<boolean> {
    const e = this.held(key, token);

    if (!e) return false;

    e.expiresAt = Date.now() + lockMs;

    return true;
  }

  private live(key: string): Entry | undefined {
    const now = Date.now();
    const p = this.pending.get(key);

    if (p !== undefined) {
      if (p.expiresAt > now) return p;

      this.pending.delete(key);
    }

    const d = this.done.get(key);

    if (d === undefined) return undefined;

    if (d.expiresAt <= now) {
      this.drop(key, d);

      return undefined;
    }

    // Marked, not moved: moving an entry on every read slows a large Map down.
    d.used = true;

    return d;
  }

  private held(key: string, token: string): Entry | undefined {
    const e = this.pending.get(key);

    return e && e.token === token && e.expiresAt > Date.now() ? e : undefined;
  }

  private drop(key: string, e: Entry): void {
    this.done.delete(key);
    this.bytes -= e.bytes;
    // The queue may still hold the entry until it is passed: not its response body, though.
    e.record = DROPPED;
  }

  /** Makes room, sparing `fresh` (the response just stored) while anything else can go. */
  private evict(fresh: Entry): void {
    // The oldest first; one read since it was last passed goes to the back once instead
    // (approximately least recently used, without moving entries on reads).
    while (this.done.size > this.maxKeys || this.bytes > this.maxBytes) {
      const e = this.order[this.head]!;

      this.order[this.head++] = undefined;

      // Dropped already (expired, swept, replaced): nothing to evict.
      if (this.done.get(e.key) !== e) continue;

      if ((e.used || e === fresh) && this.done.size > 1) {
        e.used = false;
        this.order.push(e);
      } else this.drop(e.key, e);
    }
  }

  /**
   * Drops the queue's evicted front and entries dropped some other way, once they make up
   * most of it: linear work, but only after as many operations, so O(1) amortized.
   */
  private compact(): void {
    const order = this.order;
    const queued = order.length - this.head;

    if (this.head > 1024 && this.head >= queued) {
      order.copyWithin(0, this.head);
      order.length = queued;
      this.head = 0;
    }

    if (order.length > 2 * this.done.size + 1024) {
      let at = 0;

      for (let i = this.head; i < order.length; i++) {
        const e = order[i]!;

        if (this.done.get(e.key) === e) order[at++] = e;
      }

      order.length = at;
      this.head = 0;
    }
  }
}

/** The memory store for `IdempotencyModule.forRoot({ store })`. */
export function memoryStore(options: MemoryIdempotencyStoreOptions = {}): IdempotencyStoreFactory {
  return { kind: 'memory', create: () => new MemoryIdempotencyStore(options) };
}
