import type { RedisClient } from 'bun';
import type { ServerLogger } from '../../../server/microservice-server';
import { isRefused, moveDead } from './streams-dead';
import { fieldsOf, type StreamsConfig } from './streams-keys';

/** ms a consumer may be idle, with nothing pending, before it is dropped from its group. */
export const IDLE_CONSUMER = 24 * 60 * 60 * 1000;
/** Pending entries looked at per stream and pass. */
const PER_PASS = 100;
/** ms between two warnings that a stream's entries couldn't be claimed (running, or pending). */
const WARN_INTERVAL = 60_000;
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
 *   the pattern's `:dead` stream and acked (both need XCLAIM: refused, it is warned about);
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
  /** When a warning last went out, per kind and stream key. */
  private readonly warnedAt = new Map<string, number>();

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
        await this.reclaim(key, route);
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
    this.warnAtMost(
      'refresh',
      key,
      `REDIS: could not claim the entries running here again on "${key}" (XCLAIM): ${(error as Error)?.message ?? error}; past claimIdle another server may run them too`,
    );
  }

  private claimFailed(key: string, error: unknown): void {
    this.warnAtMost(
      'claim',
      key,
      `REDIS: could not take over entries pending too long on "${key}" (XCLAIM): ${(error as Error)?.message ?? error}; the Redis user needs XCLAIM to run other servers' entries again or move them to the dead stream`,
    );
  }

  /** Warns, unless one of this kind went out for this stream in the last `WARN_INTERVAL` ms. */
  private warnAtMost(kind: 'refresh' | 'claim', key: string, message: string): void {
    const now = Date.now();
    const slot = `${kind} ${key}`;

    if (now - (this.warnedAt.get(slot) ?? Number.NEGATIVE_INFINITY) < WARN_INTERVAL) return;

    this.warnedAt.set(slot, now);
    this.logger.warn(message);
  }

  /**
   * Entries pending past `claimIdle`, from one XPENDING: those short of `maxDeliveries` are
   * claimed and run, the rest go to the dead stream. Only an entry this look found short of
   * `maxDeliveries` is run again, and XCLAIM's min-idle skips one another server took since,
   * so it runs past them only if another server ran it and `claimIdle` passed again between
   * the look and the XCLAIM that follows it at once.
   */
  private async reclaim(key: string, route: string): Promise<void> {
    const client = this.client();

    if (!client) return;

    const { group, claimIdle, maxDeliveries } = this.config;
    const pending = (await client.send('XPENDING', [
      key,
      group,
      'IDLE',
      String(claimIdle),
      '-',
      '+',
      String(PER_PASS),
    ])) as Array<[string, string, number, number]> | null;
    const claimable: string[] = [];
    const spent = new Map<string, number>();

    for (const [id, , , deliveries] of pending ?? []) {
      // One this server runs is neither run twice nor dead-lettered mid-run.
      if (this.ownEntries.has(key, id)) continue;

      if (deliveries >= maxDeliveries) spent.set(id, deliveries);
      else claimable.push(id);
    }

    // An XCLAIM the ACL refuses is warned about and the pass goes on; other errors are logged.
    const refused = (error: unknown) => this.claimFailed(key, error);

    if (claimable.length > 0) await this.claim(client, key, route, claimable, refused);

    const { ackDel, consumer, logger } = this;
    const ctx = { client, config: this.config, consumer, ackDel, logger };

    if (spent.size > 0) await moveDead(ctx, key, route, spent, refused);
  }

  /**
   * Takes the entries over (XCLAIM) and runs those it got: its min-idle-time leaves out any
   * another server claimed meanwhile. A deleted entry (trimmed) is left out too and dropped
   * from the pending list; Redis before 7 returns it as null instead.
   */
  private async claim(
    client: RedisClient,
    key: string,
    route: string,
    ids: string[],
    refused: (error: unknown) => void,
  ): Promise<void> {
    const { group, claimIdle } = this.config;
    let claimed: Array<[string, unknown] | null> | null;

    try {
      claimed = (await client.send('XCLAIM', [
        key,
        group,
        this.consumer,
        String(claimIdle),
        ...ids,
      ])) as typeof claimed;
    } catch (error) {
      if (!isRefused(error)) throw error;

      return refused(error);
    }

    for (const entry of claimed ?? []) {
      if (!entry) continue;

      this.logger.warn(`REDIS: entry ${entry[0]} of "${key}" was pending too long: run again here`);

      try {
        this.run(route, key, entry[0], fieldsOf(entry[1]));
      } catch (error) {
        // One that can't be started doesn't keep the rest of the batch from running.
        this.logger.error(`REDIS: could not run entry ${entry[0]} of "${key}"`, error);
      }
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
