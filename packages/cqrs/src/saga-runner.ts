import type { SagaFn, SagaOutput, SagaResult } from './cqrs.types';
import { EventStream } from './event-stream';
import type { IEvent } from './interfaces/message.interface';
import type { SagaHooks } from './interfaces/saga-hooks.interface';
import type { Subscribable } from './interfaces/subscribable.interface';
import { Channel } from './utils/channel.util';

/**
 * Runs one `@Saga()`: feeds it published events through a queue and dispatches what it
 * yields, one value at a time.
 *
 * - If its stream throws, the error is reported and the saga is called again with a fresh
 *   stream over the same queue, so it carries on with the events behind the one that
 *   failed. A run that fails before taking any event isn't restarted (it would fail the
 *   same way forever): the saga ends.
 * - A saga whose output completes has ended too. An ended saga's queue is dropped, and
 *   it gets no more events.
 * - While the saga isn't reading (async setup, a restart, a gap between two loops), up to
 *   `sagaQueueWarnAt` events are held for it; more are dropped, with one warning.
 */
export class SagaRunner {
  private readonly channel: Channel<IEvent>;
  private subscription: { unsubscribe(): void } | undefined;
  private stopped = false;
  private run = 0;

  constructor(
    readonly label: string,
    private readonly saga: SagaFn,
    private readonly hooks: SagaHooks,
    warnAt: number,
  ) {
    this.channel = new Channel<IEvent>(warnAt, {
      highWater: (size) => hooks.highWater(size),
      dropped: (held) => hooks.dropped(held),
    });
  }

  /** Starts the saga. Throws if the saga function throws or returns something unusable. */
  start(): void {
    // A run that crashed (or a stale observer of one) can't act once the next has started.
    const run = ++this.run;
    const deliveredAtStart = this.channel.delivered;
    const stream = new EventStream(() => this.channel.read());
    const result = this.saga(stream) as unknown;

    if (isSubscribable(result)) {
      const subscription = result.subscribe({
        next: (value) => {
          if (run === this.run) this.emit(value);
        },
        error: (error) => {
          if (run === this.run) this.crashed(error, deliveredAtStart);
        },
        complete: () => {
          if (run === this.run) this.end();
        },
      });

      // An observable may complete or fail inside subscribe(): then this run is over (the
      // saga ended, or a newer run owns the slot), so its subscription is torn down now.
      if (run === this.run && !this.stopped) this.subscription = subscription;
      else this.unsubscribe(subscription);
    } else if (isIterable(result)) {
      void this.loop(result, deliveredAtStart);
    } else {
      throw new TypeError(
        `@Saga ${this.label} must return an async iterable (an EventStream, an async generator), ` +
          `an iterable or a subscribable, got ${result === null ? 'null' : typeof result}`,
      );
    }
  }

  push(event: IEvent): void {
    this.channel.push(event);
  }

  /** Events queued or being processed. */
  get backlog(): number {
    return this.channel.pending;
  }

  /** Is it reading its stream right now? */
  get reading(): boolean {
    return this.channel.reading;
  }

  /** Has it ever read its stream? Shutdown doesn't wait for one that never did. */
  get everRead(): boolean {
    return this.channel.everRead;
  }

  /** Resolves when the saga has taken every queued event. */
  whenIdle(): Promise<void> {
    return this.channel.whenIdle();
  }

  stop(): void {
    if (this.stopped) return;

    this.stopped = true;
    this.channel.close();
    const subscription = this.subscription;

    this.subscription = undefined;

    if (subscription) this.unsubscribe(subscription);
  }

  private unsubscribe(subscription: { unsubscribe(): void }): void {
    try {
      subscription.unsubscribe();
    } catch (error) {
      this.hooks.failed(error);
    }
  }

  /**
   * Pulls an iterable saga's output. Only this loop can crash or end its run (the restart
   * it triggers starts a new loop), so it needs no run check of its own.
   */
  private async loop(result: SagaResult, deliveredAtStart: number): Promise<void> {
    try {
      for await (const value of result as AsyncIterable<SagaOutput>) {
        if (this.stopped) return;

        this.emit(value);
      }
    } catch (error) {
      this.crashed(error, deliveredAtStart);

      return;
    }

    this.end();
  }

  private emit(value: SagaOutput): void {
    if (value === null || value === undefined || this.stopped) return;

    this.hooks.dispatch(value);
  }

  /** The saga is over: drop its queue and let the bus forget it. */
  private end(): void {
    if (this.stopped) return;

    this.stop();
    this.hooks.ended();
  }

  private crashed(error: unknown, deliveredAtStart: number): void {
    if (this.stopped) return;

    this.hooks.failed(error);
    this.subscription = undefined;

    if (this.channel.delivered === deliveredAtStart) {
      this.hooks.failed(
        new Error(`@Saga ${this.label} stopped: it failed before taking any event`),
      );
      this.end();

      return;
    }

    // The queue survives (held while no reader): the new run picks up where this one failed.
    this.channel.detach();
    this.channel.rearm();

    try {
      this.start();
    } catch (restartError) {
      this.hooks.failed(restartError);
      this.end();
    }
  }
}

function isSubscribable(value: unknown): value is Subscribable<SagaOutput> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { subscribe?: unknown }).subscribe === 'function' &&
    !(Symbol.asyncIterator in value)
  );
}

function isIterable(value: unknown): value is SagaResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    (Symbol.asyncIterator in value || Symbol.iterator in value)
  );
}
