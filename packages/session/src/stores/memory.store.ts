import type {
  SessionRecord,
  SessionStore,
  SessionStoreFactory,
} from '../interfaces/store.interface';
import { hashId } from '../utils/session-id';

export interface MemorySessionStoreOptions {
  /** Sessions held at most; past it the least recently used goes first (approximately). Default 10,000. */
  max?: number;
}

interface Entry {
  /** The record without lastSeen, as JSON (copied in and out, as a remote store would). */
  json: string;
  lastSeen: number;
  expiresAt: number;
  /** Read since eviction last passed it (a second chance, so recently used sessions stay). */
  used: boolean;
}

/**
 * Sessions in this process's memory, roughly least recently used first out at `max`: for one
 * instance, tests and development. Records are copied in and out (JSON), as a remote store
 * would, so a handler can't change a stored session by keeping a reference.
 */
export class MemorySessionStore implements SessionStore {
  private readonly entries = new Map<string, Entry>();
  private readonly max: number;

  constructor(options: MemorySessionStoreOptions = {}) {
    this.max = options.max ?? 10_000;

    if (!Number.isInteger(this.max) || this.max < 1)
      throw new TypeError('memoryStore: max must be an integer >= 1');
  }

  get size(): number {
    return this.entries.size;
  }

  async get(id: string): Promise<SessionRecord | undefined> {
    const e = this.live(hashId(id));

    if (e === undefined) return undefined;

    return { ...(JSON.parse(e.json) as Omit<SessionRecord, 'lastSeen'>), lastSeen: e.lastSeen };
  }

  async create(id: string, record: SessionRecord, ttl: number): Promise<void> {
    const key = hashId(id);

    this.entries.delete(key);
    this.entries.set(key, entryOf(record, ttl));

    // The oldest first; one read since it was last passed goes to the back once instead
    // (approximately least recently used, without moving entries on reads).
    while (this.entries.size > this.max) {
      const [k, e] = this.entries.entries().next().value as [string, Entry];

      this.entries.delete(k);

      // The session just created is spared while anything else can go.
      if ((e.used || k === key) && this.entries.size > 0) {
        e.used = false;
        this.entries.set(k, e);
      }
    }
  }

  /** Writes the session whether or not it exists (the same as create()). */
  set(id: string, record: SessionRecord, ttl: number): Promise<void> {
    return this.create(id, record, ttl);
  }

  async update(id: string, record: SessionRecord, ttl: number): Promise<boolean> {
    const key = hashId(id);

    if (this.live(key) === undefined) return false;

    this.entries.set(key, entryOf(record, ttl));

    return true;
  }

  async touch(id: string, lastSeen: number, ttl: number): Promise<boolean> {
    const e = this.live(hashId(id));

    if (e === undefined) return false;

    e.lastSeen = lastSeen;
    e.expiresAt = Date.now() + ttl;

    return true;
  }

  async destroy(id: string): Promise<void> {
    this.entries.delete(hashId(id));
  }

  /** The live entry, marked as used (not moved: that slows a large Map down). */
  private live(key: string): Entry | undefined {
    const e = this.entries.get(key);

    if (e === undefined) return undefined;

    if (e.expiresAt <= Date.now()) {
      this.entries.delete(key);

      return undefined;
    }

    e.used = true;

    return e;
  }
}

function entryOf(record: SessionRecord, ttl: number): Entry {
  const { lastSeen, ...rest } = record;

  return { json: JSON.stringify(rest), lastSeen, expiresAt: Date.now() + ttl, used: false };
}

/** The memory store for `SessionModule.forRoot({ store })`. */
export function memoryStore(options: MemorySessionStoreOptions = {}): SessionStoreFactory {
  return { kind: 'memory', create: () => new MemorySessionStore(options) };
}
