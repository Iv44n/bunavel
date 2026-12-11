import type { OutboxStore } from '../dialects/outbox-store';
import { NonRetryableMessageError, OutboxError, OutboxPublishTimeoutError } from '../errors';
import type { OutboxRow } from '../interfaces/outbox-dialect.interface';
import type { OutboxMessage } from '../interfaces/outbox-message.interface';
import type { OutboxPublisher } from '../interfaces/outbox-publisher.interface';
import type { RelayRunResult } from '../interfaces/outbox-stats.interface';
import type { ResolvedOutboxOptions } from '../interfaces/resolved-outbox-options.interface';
import type { PublisherRouter } from '../publishers/publisher-router';
import { errorText, num, toMessage } from '../utils/rows';
import type { EventSink } from './event-sink';
import { decideRetry, type RetryDecision } from './retry-policy';

const emptyResult = (): RelayRunResult => ({
  claimed: 0,
  published: 0,
  retried: 0,
  deadLettered: 0,
  released: 0,
  leaseLost: 0,
});

const EXHAUSTED: RetryDecision = { dead: true, reason: 'exhausted', delayMs: 0 };

/**
 * One relay round: claim a batch under a fresh lease token, publish it with bounded
 * concurrency, and record each outcome fenced by that token (a write whose lease another
 * relay took over changes nothing and is reported as `lease-lost`).
 *
 * No publish starts unless it can finish (publishTimeout) within the lease: once the
 * batch's lease is too short for another, the rest are handed back (attempt refunded) for
 * the next claim. They are also handed back the moment `stop` aborts; started ones finish.
 */
export class BatchRunner {
  /** One controller per publish in flight; shutdown aborts them when it stops waiting. */
  private readonly inFlight = new Set<AbortController>();
  /** A round already warned that the claim leaves no time to start a publish. */
  private stalled = false;

  constructor(
    private readonly store: OutboxStore,
    private readonly router: PublisherRouter,
    private readonly sink: EventSink,
    private readonly options: ResolvedOutboxOptions,
  ) {}

  get busy(): number {
    return this.inFlight.size;
  }

  /** Abort the signal of every publish still running (shutdown gave up waiting). */
  abortInFlight(reason: unknown): void {
    for (const controller of this.inFlight) controller.abort(reason);
  }

  async run(stop?: AbortSignal): Promise<RelayRunResult> {
    const result = emptyResult();

    if (stop?.aborted) return result;

    const { batchSize, lease, concurrency, publishTimeout } = this.options.relay;
    const token = Bun.randomUUIDv7();
    // Timed from before the claim, so the lease the database set ends no earlier.
    const budget = lease - publishTimeout - Math.min(1000, lease / 10);
    const claimStart = performance.now();
    const startBy = claimStart + budget;
    const rows = await this.store.claim(batchSize, lease, token);

    result.claimed = rows.length;
    const queue = [...rows];
    let started = 0;
    const handingBack: Promise<void>[] = [];

    const handBack = () => {
      const rest = queue.splice(0);

      if (rest.length > 0) handingBack.push(this.handBack(rest, token, result));
    };

    stop?.addEventListener('abort', handBack, { once: true });

    const next = () => {
      if (stop?.aborted || performance.now() > startBy) handBack();

      return queue.shift();
    };

    try {
      const worker = async () => {
        for (let row = next(); row; row = next()) {
          started++;
          await this.deliver(row, token, result);
        }
      };

      await Promise.all(Array.from({ length: Math.min(concurrency, rows.length) }, worker));
    } finally {
      stop?.removeEventListener('abort', handBack);
      handBack();
      await Promise.all(handingBack);
    }

    this.noteProgress(rows.length, started, stop, performance.now() - claimStart, budget);

    return result;
  }

  /** Warn (once until a round makes progress) when claims eat the whole start budget. */
  private noteProgress(
    claimed: number,
    started: number,
    stop: AbortSignal | undefined,
    claimMs: number,
    budget: number,
  ): void {
    if (started > 0) this.stalled = false;

    if (claimed === 0 || started > 0 || stop?.aborted || this.stalled) return;

    this.stalled = true;
    const { lease, publishTimeout } = this.options.relay;

    this.options.logger.warn(
      `outbox relay claimed ${claimed} message(s) but started none: the claim took ${Math.round(claimMs)}ms, ` +
        `past the ${Math.round(budget)}ms left to start a publish (lease ${lease}ms - publishTimeout ${publishTimeout}ms - headroom). ` +
        'Raise relay.lease or lower relay.publishTimeout; the messages were handed back',
    );
  }

  private async handBack(rows: OutboxRow[], token: string, result: RelayRunResult): Promise<void> {
    try {
      result.released += await this.store.release(
        rows.map((r) => num(r.seq)),
        token,
      );
    } catch (error) {
      this.options.logger.warn(
        `handing back ${rows.length} unpublished message(s) failed; they're retried once their lease expires`,
        error,
      );
    }
  }

  private async deliver(row: OutboxRow, token: string, result: RelayRunResult): Promise<void> {
    const seq = num(row.seq);
    let message: OutboxMessage;

    try {
      message = toMessage(row);
    } catch (error) {
      // A row whose JSON doesn't parse can never be published.
      const fallback = { ...toMessage({ ...row, payload: 'null', headers: null }) };

      return this.failed(
        seq,
        token,
        fallback,
        undefined,
        new NonRetryableMessageError(errorText(error)),
        result,
      );
    }

    if (message.attempt > this.options.retry.attempts) {
      // Claimed past its last attempt: earlier deliveries ended with no outcome recorded
      // (the process died mid-publish), so don't publish what may be crashing relays.
      const error = new OutboxError(
        `claimed ${message.attempt} times without an outcome (retry.attempts is ${this.options.retry.attempts}); ` +
          'its deliveries may be crashing the relay',
      );

      return this.failed(seq, token, message, undefined, error, result, EXHAUSTED);
    }

    let name: string | undefined;
    const controller = new AbortController();

    this.inFlight.add(controller);
    const started = performance.now();

    try {
      const picked = this.router.pick(message);

      name = picked.name;
      await this.publishWithin(picked.publisher, message, controller);
    } catch (error) {
      this.inFlight.delete(controller);
      const reason: unknown = controller.signal.reason;

      if (controller.signal.aborted && !(reason instanceof OutboxPublishTimeoutError))
        // Shutdown cut it short: not the message's fault, so it is handed back uncharged.
        return this.handBack([row], token, result);

      return this.failed(seq, token, message, name, error, result);
    }

    this.inFlight.delete(controller);
    const durationMs = performance.now() - started;
    let kept: boolean;

    try {
      kept = await this.store.complete(seq, token, this.options.retention.published === 0);
    } catch (error) {
      this.options.logger.error(
        `message ${message.id} was published, but marking it failed; it is published again once its lease expires`,
        error,
      );

      return;
    }

    if (kept) {
      result.published++;
      this.sink.emit({ type: 'published', message, publisher: name!, durationMs });
    } else this.lost(message, result);
  }

  /** Run the publish, failing it with OutboxPublishTimeoutError after `publishTimeout`. */
  private async publishWithin(
    publisher: OutboxPublisher,
    message: OutboxMessage,
    controller: AbortController,
  ): Promise<void> {
    const ms = this.options.relay.publishTimeout;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new OutboxPublishTimeoutError(message.id, ms);

        controller.abort(error);
        reject(error);
      }, ms);
    });

    try {
      const run = (async () => publisher.publish(message, { signal: controller.signal }))();

      // A publish that rejects after the timeout won must not be an unhandled rejection.
      run.catch(() => {});
      await Promise.race([run, timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async failed(
    seq: number,
    token: string,
    message: OutboxMessage,
    publisher: string | undefined,
    error: unknown,
    result: RelayRunResult,
    decided?: RetryDecision,
  ): Promise<void> {
    const { logger } = this.options;
    const decision = decided ?? decideRetry(this.options.retry, message, error, logger);
    let kept: boolean;

    try {
      kept = await this.store.fail(seq, token, { ...decision, error: errorText(error) });
    } catch (thrown) {
      logger.error(
        `recording the failure of message ${message.id} failed; it is retried once its lease expires`,
        thrown,
      );

      return;
    }

    if (!kept) return this.lost(message, result);

    if (decision.dead) {
      result.deadLettered++;
      logger.error(
        `message ${message.id} on "${message.topic}" dead-lettered (${decision.reason}) after attempt ${message.attempt}`,
        error,
      );
      this.sink.emit({
        type: 'dead-lettered',
        message,
        publisher,
        error,
        attempt: message.attempt,
        reason: decision.reason!,
      });
    } else {
      result.retried++;
      logger.warn(
        `publishing message ${message.id} on "${message.topic}" failed (attempt ${message.attempt}); retrying in ${decision.delayMs}ms`,
        error,
      );
      this.sink.emit({
        type: 'retry-scheduled',
        message,
        publisher,
        error,
        attempt: message.attempt,
        delayMs: decision.delayMs,
      });
    }
  }

  private lost(message: OutboxMessage, result: RelayRunResult): void {
    result.leaseLost++;
    this.options.logger.warn(
      `message ${message.id}: another relay took it over (this lease expired); it may be published twice`,
    );
    this.sink.emit({ type: 'lease-lost', message });
  }
}
