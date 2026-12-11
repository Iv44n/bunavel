import { inject } from '@bunavel/core';
import { SHUTDOWN_SIGNAL } from '@bunavel/http';
import { WebhooksEvents } from '../events/webhooks-events';
import type {
  WebhookDeliveryStats,
  WebhookWorkerRunResult,
} from '../interfaces/delivery.interface';
import type { WebhookTransport } from '../interfaces/transport.interface';
import { WebhooksStorage } from '../stores/webhooks-storage';
import { settleWithin, Wakeup } from '../utils/timers';
import { WEBHOOKS_OPTIONS } from '../webhooks.constants';
import { retryDelay } from './backoff';
import { DeliveryAttempt } from './delivery-attempt';
import { HttpWebhookTransport } from './http.transport';
import { WebhookSecrets } from './webhook-secrets';

/**
 * Sends due deliveries: `inject(WebhookWorker)`. Started at bootstrap unless
 * `worker.enabled` is false or `outgoing` is off. Each round leases up to `batchSize` due
 * deliveries (no other worker, here or on another instance, gets them while the lease
 * holds), sends them `concurrency` at a time, and loops at once while rounds come back full;
 * otherwise it waits for `pollInterval` or `notify()`.
 *
 * On shutdown it stops claiming, waits up to `shutdownTimeout` for requests in flight, then
 * aborts them; an aborted attempt is retried later.
 */
export class WebhookWorker {
  private readonly options = inject(WEBHOOKS_OPTIONS);
  private readonly store = inject(WebhooksStorage).store;
  private readonly shutdownSignal = inject(SHUTDOWN_SIGNAL, { optional: true });
  readonly transport: WebhookTransport =
    this.options.transport ??
    new HttpWebhookTransport({
      allowHttp: this.options.delivery.allowHttp,
      allowPrivateNetworks: this.options.delivery.allowPrivateNetworks,
      allowedAddresses: this.options.delivery.allowedAddresses,
    });
  private readonly attempt = new DeliveryAttempt(
    this.options,
    this.store,
    inject(WebhookSecrets),
    inject(WebhooksEvents),
    this.transport,
  );
  private readonly wakeup = new Wakeup();
  private inFlight = new AbortController();
  private stopper: AbortController | undefined;
  private loop: Promise<void> | undefined;

  /** True while the loop runs in this process. */
  get running(): boolean {
    return this.loop !== undefined && !this.stopper?.signal.aborted;
  }

  /** Wake the loop now instead of at its next poll. */
  notify(): void {
    this.wakeup.wake();
  }

  stats(tenant?: string): Promise<WebhookDeliveryStats> {
    return this.store.stats(tenant, Date.now());
  }

  /**
   * Deliveries claimed per round: `batchSize`, but no more than `concurrency` lanes can send
   * within one lease, each attempt taking up to `delivery.timeout` (80% of the lease is used,
   * leaving room for the store's writes).
   */
  get batch(): number {
    const { batchSize, concurrency, lease } = this.options.worker;
    const perLane = Math.max(1, Math.floor((lease * 0.8) / this.options.delivery.timeout));

    return Math.min(batchSize, concurrency * perLane);
  }

  /** One round, by hand (tests, or a cron-driven worker with `enabled: false`). */
  async runOnce(): Promise<WebhookWorkerRunResult> {
    const { lease, concurrency } = this.options.worker;
    const { timeout } = this.options.delivery;
    const token = Bun.randomUUIDv7();
    // The store dates the lease from this instant, so the windows below count from it too.
    const claimedAt = Date.now();
    const rows = await this.store.claimDeliveries(this.batch, lease, token, claimedAt);
    // The same 20% headroom as the batch size (room for the store calls around each send).
    const leaseEnd = claimedAt + lease * 0.8;
    const result: WebhookWorkerRunResult = {
      claimed: rows.length,
      delivered: 0,
      retried: 0,
      failed: 0,
      released: 0,
      leaseLost: 0,
    };
    let next = 0;

    const lane = async () => {
      let first = true;

      while (next < rows.length) {
        const row = rows[next++]!;
        // A send that could outlive the lease (another worker would then send it too) is handed
        // back uncharged, due now. A lane's first row only needs the whole lease (boot checks
        // timeout <= 80% of it), so a slow claim still makes progress; later rows keep the margin.
        const late = Date.now() + timeout > (first ? claimedAt + lease : leaseEnd);

        first = false;

        if (this.stopper?.signal.aborted || late) {
          result.released += await this.store.releaseDeliveries([row.id], token, Date.now());
          continue;
        }

        try {
          result[await this.attempt.run(row, token, this.inFlight.signal)]++;
        } catch (error) {
          // The store failed mid-attempt (a write refused): hand it back later, the attempt
          // still charged, so a result that can't be recorded ends in `exhausted`, not a loop.
          this.options.logger.error(`webhook delivery ${row.id} could not be processed`, error);
          const now = Date.now();
          const later = now + retryDelay(this.options.retry, row.attempts, undefined);

          await this.store.releaseDeliveries([row.id], token, now, later, true).catch(() => 0);
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, rows.length) }, lane));

    return result;
  }

  /** Start the loop (bootstrap does). Idempotent. */
  start(): void {
    if (this.loop) return;

    const stopper = new AbortController();

    this.stopper = stopper;

    // A stop() that gave up waiting aborted the last one; requests of this run need a live one.
    if (this.inFlight.signal.aborted) this.inFlight = new AbortController();

    this.loop = this.lead(stopper.signal);
  }

  /** Stop claiming, wait up to `shutdownTimeout` for requests in flight, then abort them. */
  async stop(): Promise<void> {
    const stopper = this.stopper;

    if (!stopper) return;

    stopper.abort();
    const loop = this.loop;

    if (loop && !(await settleWithin(loop, this.options.worker.shutdownTimeout))) {
      this.options.logger.warn(
        'webhook requests still in flight at shutdown; aborting them (they are retried)',
      );
      this.inFlight.abort(new Error('the application is shutting down'));
      await settleWithin(loop, 1000);
    }

    this.loop = undefined;
  }

  private async lead(signal: AbortSignal): Promise<void> {
    const { pollInterval } = this.options.worker;

    while (!signal.aborted) {
      let full = false;

      try {
        const round = await this.runOnce();

        full = round.claimed >= this.batch && round.released < round.claimed;
      } catch (error) {
        this.options.logger.error(
          'webhook worker round failed; retrying after the poll interval',
          error,
        );
      }

      if (signal.aborted) break;

      if (!full) await this.wakeup.wait(pollInterval, signal);
    }
  }

  onApplicationBootstrap(): void {
    if (!this.options.outgoing || !this.options.worker.enabled) return;

    if (this.shutdownSignal?.aborted) return;

    this.start();
    this.shutdownSignal?.addEventListener('abort', () => this.stopper?.abort(), { once: true });
  }

  beforeApplicationShutdown(): Promise<void> {
    return this.stop();
  }
}
