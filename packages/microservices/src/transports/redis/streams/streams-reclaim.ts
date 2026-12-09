import type { RedisClient } from 'bun';
import type { ServerLogger } from '../../../server/microservice-server';
import { ackEntry, deadKey, fieldsOf, type StreamsConfig } from './streams-keys';

/** ms a consumer may be idle, with nothing pending, before it is dropped from its group. */
export const IDLE_CONSUMER = 24 * 60 * 60 * 1000;
/** Pending entries looked at per stream and pass. */
const PER_PASS = 100;

/**
 * A server's periodic pass over its streams (every `claimInterval` ms, jittered):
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
  ) {}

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
    const delay = claimInterval * (0.8 + Math.random() * 0.4);
    this.timer = setTimeout(() => {
      this.running = this.pass().finally(() => {
        this.running = undefined;
        this.schedule();
      });
    }, delay);
    this.timer.unref?.();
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
      // A deleted entry (trimmed) comes back as null.
      if (!entry) continue;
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
