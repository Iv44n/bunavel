import type { RedisClient } from 'bun';
import type { ServerLogger } from '../../../server/microservice-server';
import { ackEntry, deadKey, fieldsOf, type StreamsConfig } from './streams-keys';

/** ms a consumer may be idle, with nothing pending, before it is dropped from its group. */
export const IDLE_CONSUMER = 24 * 60 * 60 * 1000;
/** Pending entries looked at per stream and pass. */
const PER_PASS = 100;
/** ms between two warnings that running entries couldn't be claimed again. */
const REFRESH_WARN_INTERVAL = 60_000;
/** The most a pass's delay is stretched by, to keep servers' passes apart. */
const JITTER_MAX = 1.2;

/**
 * Throws unless `claimInterval`, stretched by its jitter, is below `claimIdle`: a pass must come
 * round before an entry this server runs has been idle that long, or another server takes it
 * for a dead one.
 */
export function assertClaimTimings<T extends Pick<StreamsConfig, 'claimIdle' | 'claimInterval'>>(
  config: T,
): T {
  if (config.claimInterval * JITTER_MAX >= config.claimIdle)
    throw new Error(
      `REDIS: streams.claimInterval (${config.claimInterval} ms) times ${JITTER_MAX} (its jitter) must be below streams.claimIdle (${config.claimIdle} ms), or entries still running get claimed and run again`,
    );
  return config;
}

/** The entries a server's handlers are running, per stream key. */
export class RunningEntries {
  private readonly byKey = new Map<string, Set<string>>();

  add(key: string, id: string): void {
    let ids = this.byKey.get(key);
    if (!ids) this.byKey.set(key, (ids = new Set()));
    ids.add(id);
  }

  delete(key: string, id: string): void {
    const ids = this.byKey.get(key);
    if (!ids?.delete(id)) return;
    if (ids.size === 0) this.byKey.delete(key);
  }

  has(key: string, id: string): boolean {
    return this.byKey.get(key)?.has(id) ?? false;
  }

  of(key: string): string[] {
    return [...(this.byKey.get(key) ?? [])];
  }
}

/**
 * A server's periodic pass over its streams (every `claimInterval` ms, jittered):
 * - the entries this server is still running are claimed again by it (XCLAIM JUSTID), which
 *   resets their idle time, so a long handler isn't taken for a dead one and run twice;
 * - an entry pending longer than `claimIdle` (its server died, or is stuck) is claimed and
 *   run here, unless it was delivered `maxDeliveries` times already: then it is copied to
 *   the pattern's `:dead` stream and acked;
 * - consumers idle for a day with nothing pending are dropped, so restarted servers don't
 *   pile up in the group;
 * - a group whose backlog (`lag`) passes 80 % of `maxLength` is warned about: trimming the
 *   stream further would lose entries no server has read.
 */
export class StreamsReclaimer {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private stopped = false;
  private readonly lagWarned = new Set<string>();
  private refreshWarnedAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly client: () => RedisClient | undefined,
    private readonly config: StreamsConfig,
    private readonly consumer: string,
    private readonly keys: ReadonlyArray<{ key: string; route: string }>,
    private readonly logger: ServerLogger,
    /** Runs a claimed entry as a fresh read would. */
    private readonly run: (
      route: string,
      key: string,
      id: string,
      fields: Record<string, string>,
    ) => void,
    /** Redis has XACKDEL: a dead-lettered entry leaves the stream as it is acked. */
    private readonly ackDel = false,
    /** ms a consumer may be idle, nothing pending, before it is dropped (tests shorten it). */
    private readonly idleConsumer = IDLE_CONSUMER,
    /** The entries this server is running. */
    private readonly ownEntries = new RunningEntries(),
  ) {
    assertClaimTimings(config);
  }

  start(): void {
    this.stopped = false;
    this.schedule();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  /** One pass now (tests call it directly). */
  async pass(): Promise<void> {
    for (const { key, route } of this.keys) {
      if (this.stopped) return;
      // On its own: refused (an ACL), it mustn't stop the rest of the pass.
      await this.refresh(key).catch((error: unknown) => this.refreshFailed(key, error));
      try {
        await this.deadLetter(key, route);
        await this.claim(key, route);
        await this.dropIdleConsumers(key);
        await this.checkLag(key);
      } catch (error) {
        this.logger.error(`REDIS: reclaiming "${key}" failed`, error);
      }
    }
  }

  private schedule(): void {
    if (this.stopped) return;
    const { claimInterval } = this.config;
    const delay = claimInterval * (2 - JITTER_MAX + Math.random() * 2 * (JITTER_MAX - 1));
    this.timer = setTimeout(() => {
      this.running = this.pass().finally(() => {
        this.running = undefined;
        this.schedule();
      });
    }, delay);
    this.timer.unref?.();
  }

  /** Claims its running entries again: their idle time starts over (deliveries don't grow). */
  private async refresh(key: string): Promise<void> {
    const client = this.client();
    const ids = this.ownEntries.of(key);
    if (!client || ids.length === 0) return;
    const { group } = this.config;
    for (let i = 0; i < ids.length; i += PER_PASS)
      await client.send('XCLAIM', [
        key,
        group,
        this.consumer,
        '0',
        ...ids.slice(i, i + PER_PASS),
        'JUSTID',
      ]);
  }

  private refreshFailed(key: string, error: unknown): void {
    const now = Date.now();
    if (now - this.refreshWarnedAt < REFRESH_WARN_INTERVAL) return;
    this.refreshWarnedAt = now;
    this.logger.warn(
      `REDIS: could not claim the entries running here again on "${key}" (XCLAIM): ${(error as Error)?.message ?? error}; past claimIdle another server may run them too`,
    );
  }

  /** Entries pending past `claimIdle` that ran out of deliveries go to the dead stream. */
  private async deadLetter(key: string, route: string): Promise<void> {
    const client = this.client();
    if (!client) return;
    const { group, claimIdle, maxDeliveries, maxLength, prefix } = this.config;
    const pending = (await client.send('XPENDING', [
      key,
      group,
      'IDLE',
      String(claimIdle),
      '-',
      '+',
      String(PER_PASS),
    ])) as Array<[string, string, number, number]> | null;
    for (const [id, , , deliveries] of pending ?? []) {
      if (deliveries < maxDeliveries) continue;
      const entries = (await client.send('XRANGE', [key, id, id])) as Array<[string, unknown]>;
      const fields = entries?.[0]?.[1];
      if (Array.isArray(fields)) {
        const extra = ['dead-from', key, 'dead-id', id, 'deliveries', String(deliveries)];
        await client.send('XADD', [
          deadKey(prefix, route),
          'MAXLEN',
          '~',
          String(maxLength),
          '*',
          ...fields.map(String),
          ...extra,
        ]);
      }
      await ackEntry(client, this.ackDel, key, group, id);
      this.logger.warn(
        `REDIS: entry ${id} of "${key}" was delivered ${deliveries} times (maxDeliveries ${maxDeliveries}): moved to its dead stream`,
      );
    }
  }

  /** Entries pending past `claimIdle` are taken over by this server and run. */
  private async claim(key: string, route: string): Promise<void> {
    const client = this.client();
    if (!client) return;
    const { group, claimIdle } = this.config;
    const result = (await client.send('XAUTOCLAIM', [
      key,
      group,
      this.consumer,
      String(claimIdle),
      '0-0',
      'COUNT',
      String(PER_PASS),
    ])) as [string, Array<[string, unknown] | null>, unknown] | null;
    for (const entry of result?.[1] ?? []) {
      // A deleted entry (trimmed) comes back as null; one this server runs isn't run twice.
      if (!entry || this.ownEntries.has(key, entry[0])) continue;
      this.logger.warn(`REDIS: entry ${entry[0]} of "${key}" was pending too long: run again here`);
      this.run(route, key, entry[0], fieldsOf(entry[1]));
    }
  }

  private async dropIdleConsumers(key: string): Promise<void> {
    const client = this.client();
    if (!client) return;
    const { group } = this.config;
    const consumers = (await client.send('XINFO', ['CONSUMERS', key, group])) as Array<
      Record<string, unknown>
    >;
    for (const consumer of consumers ?? []) {
      const name = String(consumer.name);
      if (name === this.consumer || Number(consumer.pending) > 0) continue;
      if (Number(consumer.idle) < this.idleConsumer) continue;
      await client.send('XGROUP', ['DELCONSUMER', key, group, name]);
    }
  }

  private async checkLag(key: string): Promise<void> {
    const client = this.client();
    if (!client) return;
    const { group, maxLength } = this.config;
    const groups = (await client.send('XINFO', ['GROUPS', key])) as Array<Record<string, unknown>>;
    const mine = (groups ?? []).find((g) => g.name === group);
    const lag = Number(mine?.lag);
    if (!Number.isFinite(lag) || lag < maxLength * 0.8) {
      this.lagWarned.delete(key);
      return;
    }
    if (this.lagWarned.has(key)) return;
    this.lagWarned.add(key);
    this.logger.warn(
      `REDIS: group "${group}" of "${key}" is ${lag} entries behind, near the stream's maxLength (${maxLength}): trimming will lose entries nobody read`,
    );
  }
}
