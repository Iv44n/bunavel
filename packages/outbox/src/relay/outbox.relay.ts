import { inject, ModuleRef, type Token } from '@bunavel/core';
import { SHUTDOWN_SIGNAL } from '@bunavel/http';
import { OutboxStore } from '../dialects/outbox-store';
import { OutboxError } from '../errors';
import type { OutboxEvent } from '../interfaces/outbox-event.interface';
import type { OutboxStats, RelayRunResult } from '../interfaces/outbox-stats.interface';
import { OUTBOX_OPTIONS } from '../outbox.constants';
import { OutboxExplorer } from '../outbox.explorer';
import { OutboxInbox } from '../outbox-inbox.service';
import { LocalPublisher } from '../publishers/local.publisher';
import { PublisherRouter } from '../publishers/publisher-router';
import { loadLocks } from '../utils/peers';
import { settleWithin } from '../utils/timers';
import { BatchRunner } from './batch-runner';
import { EventSink } from './event-sink';
import { RelayLeadership } from './leadership';
import { RetentionSweeper } from './retention';
import { Wakeup } from './wakeup';

/**
 * Publishes committed messages: `inject(OutboxRelay)`. Started at bootstrap unless
 * `relay.enabled` is false. Each round claims up to `batchSize` due messages, publishes them,
 * and loops at once while batches come back full; otherwise it waits for `pollInterval`, a
 * NOTIFY (Postgres) or `outbox.notify()`.
 *
 * On shutdown, SHUTDOWN_SIGNAL stops it claiming at once; beforeApplicationShutdown hands
 * back claimed messages not started yet and waits up to `shutdownTimeout` for publishes in
 * flight, before SqlModule closes the connection.
 */
export class OutboxRelay {
  private readonly options = inject(OUTBOX_OPTIONS);
  private readonly store = inject(OutboxStore);
  private readonly explorer = inject(OutboxExplorer);
  private readonly moduleRef = inject(ModuleRef);
  private readonly shutdownSignal = inject(SHUTDOWN_SIGNAL, { optional: true });
  private readonly logger = this.options.logger;
  private readonly sink = new EventSink(this.options.onEvent, this.logger);
  private readonly router = new PublisherRouter(
    this.options.publishers,
    this.options.route,
    new LocalPublisher(this.explorer, inject(OutboxInbox)),
    this.explorer,
  );
  private readonly runner = new BatchRunner(this.store, this.router, this.sink, this.options);
  private readonly wakeup = new Wakeup(this.logger);
  private readonly retention = new RetentionSweeper(this.store, this.options);
  private leadership: RelayLeadership | undefined;
  private stopper: AbortController | undefined;
  private loop: Promise<void> | undefined;
  private starting: Promise<void> | undefined;

  /** True while the loop runs in this process (with `leader`: while this instance leads). */
  get active(): boolean {
    if (!this.loop || this.stopper?.signal.aborted) return false;

    return this.leadership ? this.leadership.leading : true;
  }

  /** Subscribe to relay events (published, retry-scheduled, dead-lettered, lease-lost). */
  on(listener: (event: OutboxEvent) => void): () => void {
    return this.sink.on(listener);
  }

  /** Wake the loop now instead of at its next poll. */
  notify(): void {
    this.wakeup.wake();
  }

  stats(): Promise<OutboxStats> {
    return this.store.stats();
  }

  /**
   * One round, by hand (tests, a cron-driven relay with `enabled: false`). On SQLite, never
   * from inside an open `sql.begin()` on the outbox's client: it waits for that transaction.
   */
  async runOnce(): Promise<RelayRunResult> {
    await this.router.init((token) => this.resolve(token));

    return this.runner.run();
  }

  /** Delete published rows and inbox records past their retention now. */
  sweep(): Promise<{ published: number; inbox: number; keys: number }> {
    return this.retention.sweep();
  }

  /** Start the loop (bootstrap does, unless `relay.enabled` is false). Idempotent. */
  start(): Promise<void> {
    return (this.starting ??= this.begin().finally(() => {
      this.starting = undefined;
    }));
  }

  private async begin(): Promise<void> {
    if (this.loop) return;

    await this.router.init((token) => this.resolve(token));
    const { relay } = this.options;

    // Everything that can fail comes before LISTEN, so a failed start leaves nothing open.
    if (relay.leader !== undefined) {
      const { Locks } = await loadLocks();
      const locks = this.resolve(Locks);

      if (!locks)
        throw new OutboxError(
          'OutboxModule: relay.leader needs LocksModule from @bunavel/locks to be registered',
        );

      this.leadership = new RelayLeadership(relay.leader, locks, this.logger);
    }

    if (this.store.dialect.supportsListen && relay.listen !== false)
      await this.wakeup.listen(this.store.sql, relay.channel); // logs and polls on failure

    const stopper = new AbortController();

    this.stopper = stopper;
    this.loop = this.leadership
      ? this.leadership.campaign(stopper.signal, (signal) => this.lead(signal))
      : this.lead(stopper.signal);
  }

  /**
   * Stop claiming, hand back what isn't started, and wait up to `shutdownTimeout` for
   * publishes in flight; then abort their signals. A publish that ends on that abort is
   * handed back uncharged; one that ignores it keeps its lease and is published again (by
   * any relay) once the lease expires.
   */
  async stop(): Promise<void> {
    const stopper = this.stopper;

    if (!stopper) return;

    stopper.abort();
    await this.wakeup.unlisten();
    const { shutdownTimeout } = this.options.relay;

    if (this.loop && !(await settleWithin(this.loop, shutdownTimeout))) {
      this.logger.warn(
        `${this.runner.busy} outbox publish(es) still running after ${shutdownTimeout}ms; aborting them ` +
          '(they are handed back and published again)',
      );
      this.runner.abortInFlight(new OutboxError('the application is shutting down'));
      await settleWithin(this.loop, Math.min(1000, shutdownTimeout));
    }

    const sweeping = this.retention.pending;

    if (sweeping) await settleWithin(sweeping, shutdownTimeout);

    this.loop = undefined;
  }

  private async lead(signal: AbortSignal): Promise<void> {
    const { batchSize, pollInterval } = this.options.relay;

    while (!signal.aborted) {
      // Loop at once only after a full batch that made progress; a round that handed
      // everything back (claims slower than the start budget) waits like an idle one.
      let full = false;

      try {
        const round = await this.runner.run(signal);

        full = round.claimed >= batchSize && round.released < round.claimed;
      } catch (error) {
        this.logger.error('outbox relay round failed; retrying after the poll interval', error);
      }

      this.retention.maybeSweep();

      if (signal.aborted) break;

      if (!full) await this.wakeup.wait(pollInterval, signal);
    }
  }

  // ---- lifecycle ----

  async onApplicationBootstrap(): Promise<void> {
    if (!this.options.relay.enabled) return;

    if (this.shutdownSignal?.aborted) return;

    await this.start();
    // Stop claiming the moment close() starts; beforeApplicationShutdown does the waiting.
    this.shutdownSignal?.addEventListener('abort', () => this.stopper?.abort(), { once: true });
  }

  beforeApplicationShutdown(): Promise<void> {
    return this.stop();
  }

  /** A provider from the app: the outbox module's view first, then any module. */
  private resolve<T>(token: Token<T>): T | undefined {
    const own = this.moduleRef.get(token, { optional: true });

    if (own !== undefined) return own;

    for (const mod of this.moduleRef.container.modules)
      if (mod.records.has(token)) return mod.get(token, { optional: true });

    return undefined;
  }
}
