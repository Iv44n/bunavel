import type { RedisClient } from 'bun';
import type { ServerLogger } from '../../../server/microservice-server';
import { compareIds, fieldsOf } from './streams-keys';
import type { RunningEntries } from './streams-reclaim';
import { groupMark, regroup, type StreamMark } from './streams-regroup';

/**
 * Creates `group` on each stream, past `from`: by default at its end (listen(): a new group
 * doesn't run what came before it).
 */
export async function createGroups(
  client: RedisClient,
  streams: ReadonlyArray<{ key: string }>,
  group: string,
  from = '$',
): Promise<void> {
  for (const { key } of streams)
    await client
      .send('XGROUP', ['CREATE', key, group, from, 'MKSTREAM'])
      .catch((error: unknown) => {
        if (!String((error as Error)?.message).startsWith('BUSYGROUP')) throw error;
      });
}

/** An entry read for this server's group. */
export interface ReadEntry {
  route: string;
  key: string;
  id: string;
  fields: Record<string, string>;
}

type Stream = { key: string; route: string };

/** ms past `block` that close() waits for a read before it closes the connection anyway. */
const CLOSE_GRACE = 1000;
/** ms close() gives CLIENT UNBLOCK before it closes the connection under a blocked read. */
const UNBLOCK_GRACE = 200;
/** ms a stream that failed is left out of reads, and between its warnings. */
const FAILED_STREAM_RETRY = 30_000;

/**
 * Reads a server's streams for its group, on a connection of its own: one XREADGROUP over
 * every stream, so it wakes at once for an entry on any of them. Redis applies COUNT per
 * stream, so it is the free slots split across the streams that gave entries last time (all
 * of them after a read that brought nothing): a busy stream drains at up to `free` per read,
 * and what a read brings stays near `free`. `take()` hands out at most what was asked for and
 * holds the rest, already in this consumer's pending list (registered as running, so neither
 * this server's reclaimer nor another's takes them), interleaved across streams so one busy
 * stream doesn't keep another's entries waiting.
 *
 * Redis is read again only once nothing is held; the read blocks (up to `block` ms) only
 * after one that brought nothing. A stream whose group is gone gets it again: from the start
 * if its key was deleted (every entry in the stream now is new), else past the last entry this
 * reader was given (or where its group was at open), so nothing is delivered twice (see
 * regroup()); one that still fails is warned about and left out a while.
 * close() ends a blocked read: CLIENT UNBLOCK from `main` with the reader's current id (read
 * again on each reconnect), else, or if that doesn't end it soon, by closing the connection
 * (a read that took entries just then leaves them pending, to be reclaimed).
 */
export class StreamsReader {
  private held: ReadEntry[] = [];
  /** The last read brought nothing: the next one blocks. */
  private quiet = false;
  /** Streams the last read got entries from (all, at first and after an empty read). */
  private active: number;
  private busy = false;
  private blocking = false;
  private closed = false;
  /** The reader connection's CLIENT ID while connected, if it may be read. */
  private clientId: string | undefined;
  private wake: (() => void) | undefined;
  /** Streams left out after a failure, until this time. */
  private readonly failed = new Map<string, number>();
  /** Per stream key, the entry with the highest id this reader was given (a lost group's mark). */
  private readonly given = new Map<string, StreamMark>();
  /** Per stream key, where its group was at open: the mark when none was given. */
  private readonly starts = new Map<string, StreamMark>();

  private constructor(
    private readonly client: RedisClient,
    private readonly main: () => RedisClient | undefined,
    private readonly options: ReaderOptions,
  ) {
    this.active = options.streams.length;
  }

  /** A reader on `client`; it can't fail (an id it may not read is left out). */
  static async open(
    client: RedisClient,
    main: () => RedisClient | undefined,
    options: ReaderOptions,
  ): Promise<StreamsReader> {
    const reader = new StreamsReader(client, main, options);

    await reader.identify();
    await reader.markStarts();
    // Ids aren't kept across a reconnect: read again, never a stale one (another client's).
    client.onconnect = () => void reader.identify();
    client.onclose = () => (reader.clientId = undefined);

    return reader;
  }

  /** Entries held from earlier reads. */
  get holding(): number {
    return this.held.length;
  }

  /** Up to `free` held entries, in turn across streams. */
  take(free: number): ReadEntry[] {
    return this.held.splice(0, free);
  }

  /** Every held entry. */
  takeAll(): ReadEntry[] {
    return this.held.splice(0);
  }

  /** Reads Redis for up to `free` entries (more are held); blocks if the last read was empty. */
  async read(free: number): Promise<ReadEntry[]> {
    const streams = this.readable();

    if (streams.length === 0) {
      await this.sleep(this.options.block);

      return [];
    }

    const { group, consumer, block } = this.options;
    // Split across the streams that just gave entries, but never more than 2 × free in all,
    // however many turn busy at once.
    const cap = Math.max(1, Math.floor((2 * free) / streams.length));
    const count = Math.max(1, Math.min(Math.ceil(free / Math.max(1, this.active)), cap));
    const blocking = this.quiet;

    // Checked right before sending: an UNBLOCK can't end a read that hasn't started yet.
    if (this.closed) return [];

    this.busy = true;
    this.blocking = blocking;
    let result: Record<string, unknown> | null;

    try {
      result = (await this.client.send('XREADGROUP', [
        'GROUP',
        group,
        consumer,
        'COUNT',
        String(count),
        ...(blocking ? ['BLOCK', String(block)] : []),
        'STREAMS',
        ...streams.map((s) => s.key),
        ...streams.map(() => '>'),
      ])) as Record<string, unknown> | null;
    } catch (error) {
      // Dropped: its id ends with it (Bun's onclose is for close() only).
      if (!this.client.connected) this.clientId = undefined;

      if (!(await this.recover(error))) throw error;

      return [];
    } finally {
      this.busy = this.blocking = false;

      if (this.closed) this.client.close();
    }

    const perStream = streams.map(({ key, route }) => {
      const entries = result?.[key];

      if (!Array.isArray(entries)) return [];

      return (entries as Array<[string, unknown]>).map((raw) => {
        const [id, fields] = raw;

        // Pending from now on: kept from being claimed until it has run.
        this.options.running.add(key, id);
        const last = this.given.get(key);

        if (last === undefined || compareIds(id, last[0]) > 0) this.given.set(key, raw);

        return { route, key, id, fields: fieldsOf(fields) };
      });
    });
    const gave = perStream.filter((entries) => entries.length > 0).length;

    this.active = gave > 0 ? gave : this.options.streams.length;
    this.held = interleave(perStream);
    this.quiet = this.held.length === 0;

    return this.take(free);
  }

  /** Ends a blocked read now, and the connection once a read is done. */
  close(): void {
    if (this.closed) return;

    this.closed = true;
    this.wake?.();

    if (!this.busy) return this.client.close();

    const id = this.clientId;

    if (this.blocking && id !== undefined && this.client.connected)
      this.main()
        ?.send('CLIENT', ['UNBLOCK', id])
        .catch(() => {});

    // No id, an UNBLOCK too early or lost, or a dead connection: closed anyway.
    const grace = this.blocking ? UNBLOCK_GRACE : this.options.block + CLOSE_GRACE;

    setTimeout(() => this.client.close(), grace).unref?.();
  }

  /**
   * Where each stream's group is at open, the mark of a lost group when this reader was given
   * nothing there yet (an XGROUP DESTROY then replays nothing the group had passed; unread, `0`).
   */
  private async markStarts(): Promise<void> {
    await Promise.all(
      this.options.streams.map(async ({ key }) => {
        const mark = await groupMark(this.client, key, this.options.group);

        if (mark) this.starts.set(key, mark);
      }),
    );
  }

  /** Reads the connection's CLIENT ID; refused (no `client` permission), close() closes it. */
  private async identify(): Promise<void> {
    this.clientId = undefined;

    try {
      this.clientId = String(await this.client.send('CLIENT', ['ID']));
    } catch {}
  }

  /** Waits `ms`, or until close(). */
  sleep(ms: number): Promise<void> {
    if (this.closed) return Promise.resolve();

    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.wake = undefined;
        resolve();
      }, ms);

      this.wake = () => {
        clearTimeout(timer);
        this.wake = undefined;
        resolve();
      };
    });
  }

  private readable(): Stream[] {
    const now = Date.now();

    return this.options.streams.filter((s) => (this.failed.get(s.key) ?? 0) <= now);
  }

  /**
   * A stream named by a NOGROUP error (its key was deleted, or its group destroyed): its group is
   * made again (see regroup()), and the streams read on. If that fails, it is warned about and
   * left out a while.
   */
  private async recover(error: unknown): Promise<boolean> {
    const message = String((error as Error)?.message);

    // A key deleted under a blocked read: the next read finds its group gone, and makes it.
    if (message.startsWith('UNBLOCKED')) return true;

    const key = /^NOGROUP No such key '(.*)' or consumer group/.exec(message)?.[1];

    if (key === undefined || !this.options.streams.some((s) => s.key === key)) return false;

    const { group, logger } = this.options;

    try {
      const mark = this.given.get(key) ?? this.starts.get(key);
      const made = await regroup(this.client, key, group, mark);

      // Another stream: what was marked in the old one says nothing about it.
      if (made.from === '0') {
        this.given.delete(key);
        this.starts.delete(key);
      }

      logger.warn(
        `REDIS: the group "${group}" of "${key}" was gone (${message}); made it again, ${made.where}`,
      );
    } catch (cause) {
      this.failed.set(key, Date.now() + FAILED_STREAM_RETRY);
      logger.warn(
        `REDIS: could not read "${key}" (${message}), nor make its group again (${(cause as Error)?.message}); reading the other streams, and it again in ${FAILED_STREAM_RETRY / 1000} s`,
      );
    }

    return true;
  }
}

export interface ReaderOptions {
  group: string;
  consumer: string;
  streams: readonly Stream[];
  block: number;
  running: RunningEntries;
  logger: ServerLogger;
}

/** The entries of each stream taken in turn: the first of each, then the second of each... */
function interleave(perStream: ReadEntry[][]): ReadEntry[] {
  const out: ReadEntry[] = [];

  for (let i = 0; out.length < perStream.reduce((n, s) => n + s.length, 0); i++)
    for (const entries of perStream) if (i < entries.length) out.push(entries[i]!);

  return out;
}
