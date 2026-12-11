import { refuseNotReady } from './utils/refuse-while-building.util';
import { inject } from '@bunavel/core';
import {
  currentModuleRef,
  instrumentationOf,
  observe,
  runOutsideCall,
} from '@bunavel/core/internal';
import { CommandBus } from './command-bus';
import { BEFORE_DISPATCH, CQRS_OPTIONS } from './cqrs.constants';
import type { SagaFn } from './cqrs.types';
import type { ExecuteOptions } from './interfaces/execute-options.interface';
import type { HandlerEntry } from './interfaces/handler-def.interface';
import type { IEvent } from './interfaces/message.interface';
import { SagaRunner } from './saga-runner';
import { UnhandledExceptionBus } from './unhandled-exception-bus';
import { invoke } from './utils/invoke.util';
import { messageClassOf } from './utils/message-class.util';
import { readOptions } from './utils/options.util';

const RESOLVED = Promise.resolve();

/**
 * Delivers an event to every saga and every `@EventsHandler` of its class. Sagas get it
 * first, so an event a handler publishes reaches them after this one. Handlers start
 * synchronously, in registration order; their errors go to the UnhandledExceptionBus,
 * never to the publisher.
 */
export class EventBus {
  /** @internal */
  // Until the explorer exists, providers are still being built: refuse.
  [BEFORE_DISPATCH]: (() => void) | undefined = refuseNotReady;

  private readonly commandBus = inject(CommandBus);
  private readonly unhandled = inject(UnhandledExceptionBus);
  private readonly options = readOptions(inject(CQRS_OPTIONS, { optional: true }));
  private readonly handlers = new Map<Function, HandlerEntry[]>();
  private sagas: readonly SagaRunner[] = [];
  private readonly pending = new Set<Promise<unknown>>();
  private readonly instrumentation = instrumentationOf(currentModuleRef());

  /**
   * Hands the event to every saga, then calls every handler of the event's class (exact
   * class: a subclass has its own handlers). Resolves once those handlers settle; never
   * rejects because of a handler. Throws a TypeError for something that isn't a class
   * instance (an array included: use `publishAll()`).
   */
  publish<E extends IEvent>(event: E, options?: ExecuteOptions): Promise<void> {
    this[BEFORE_DISPATCH]?.();

    if (Array.isArray(event))
      throw new TypeError('EventBus.publish() takes one event: use publishAll() for an array');

    const type = messageClassOf(event, 'event');

    // Sagas and handlers react to the event outside the call (a request, a message) that
    // publishes it, awaited or not (their errors never reach the publisher): its abort
    // doesn't refuse their commands. A handler's transaction that joins one still open around
    // the publish commits or rolls back with that one.
    return runOutsideCall(() => this.deliver(event, type, options));
  }

  private deliver(
    event: IEvent,
    type: Function,
    options: ExecuteOptions | undefined,
  ): Promise<void> {
    for (const saga of this.sagas) saga.push(event);

    const list = this.handlers.get(type);

    if (!list) return RESOLVED;

    const runs = list.map((entry) =>
      observe(
        this.instrumentation,
        () => ({
          kind: 'internal',
          op: 'cqrs.event',
          name: type.name,
          attributes: { 'bunavel.cqrs.handler': entry.label },
        }),
        () =>
          invoke(entry, options?.scope, (handler) =>
            (handler as { handle(e: object): unknown }).handle(event),
          ),
      ).catch((exception: unknown) =>
        this.unhandled.publish({
          exception,
          cause: event,
          source: 'event-handler',
          handler: entry.label,
        }),
      ),
    );

    return this.track(Promise.all(runs).then(() => undefined));
  }

  /** `publish()` for each event, in order. Resolves once every handler settles. */
  publishAll<E extends IEvent>(events: readonly E[], options?: ExecuteOptions): Promise<void> {
    if (!Array.isArray(events))
      throw new TypeError('EventBus.publishAll() takes an array of events');

    for (const event of events) {
      if (Array.isArray(event)) throw new TypeError('EventBus.publishAll() takes a flat array');

      messageClassOf(event, 'event');
    }

    const runs = events.map((event) => this.publish(event, options));

    return Promise.all(runs).then(() => undefined);
  }

  /**
   * Resolves when running event handlers and saga commands settle and every saga has
   * taken its queued events. Never rejects.
   */
  idle(): Promise<void> {
    return this.settle(() => true);
  }

  /** Waits for running work and for the sagas `include` selects to take their events. */
  private async settle(include: (saga: SagaRunner) => boolean): Promise<void> {
    for (;;) {
      const busy = this.sagas.filter((s) => s.backlog > 0 && include(s));

      if (this.pending.size === 0 && busy.length === 0) return;

      await Promise.allSettled([...this.pending, ...busy.map((s) => s.whenIdle())]);
    }
  }

  /** @internal Adds an event handler (the explorer calls this). */
  addHandler(type: Function, entry: HandlerEntry): void {
    const list = this.handlers.get(type);

    if (list) list.push(entry);
    else this.handlers.set(type, [entry]);
  }

  /** @internal Starts a saga (the explorer calls this). */
  addSaga(label: string, saga: SagaFn): void {
    const report = (exception: unknown, source: 'saga' | 'saga-command', cause?: object) =>
      this.unhandled.publish({ exception, cause, source, handler: label });
    const runner: SagaRunner = new SagaRunner(
      label,
      saga,
      {
        dispatch: (command) => {
          this.track(
            this.commandBus
              .execute(command)
              .catch((exception: unknown) => report(exception, 'saga-command', command)),
          );
        },
        failed: (exception) => report(exception, 'saga'),
        ended: () => {
          this.sagas = this.sagas.filter((s) => s !== runner);
        },
        highWater: (size) =>
          this.unhandled.warn(
            `@Saga ${label} has ${size} events waiting: it takes them slower than they are published`,
          ),
        dropped: (held) =>
          this.unhandled.warn(
            `@Saga ${label} isn't reading its event stream and already holds ${held} events: ` +
              'dropping events until it reads (this is logged once)',
          ),
      },
      this.options.sagaQueueWarnAt,
    );

    this.sagas = [...this.sagas, runner];

    try {
      runner.start();
    } catch (error) {
      this.sagas = this.sagas.filter((s) => s !== runner);
      throw error;
    }
  }

  /**
   * Lets running handlers and saga commands finish, and sagas take their queued events,
   * up to `shutdownTimeout`; then logs what is left. A saga that never read its stream
   * isn't waited for (nothing says it will start now).
   */
  async beforeApplicationShutdown(): Promise<void> {
    const waited = new Set(this.sagas.filter((s) => s.everRead));
    const include = (s: SagaRunner) => waited.has(s);

    if (this.pending.size === 0 && this.sagas.every((s) => s.backlog === 0 || !include(s))) return;

    const timeout = this.options.shutdownTimeout;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      // setTimeout clamps delays above 2^31-1 ms to ~1 ms: treat those as "wait forever".
      if (timeout <= 2 ** 31 - 1) timer = setTimeout(() => resolve('timeout'), timeout);
    });
    const result = await Promise.race([this.settle(include).then(() => 'done' as const), timedOut]);

    clearTimeout(timer);

    if (result === 'timeout') {
      const stuck = this.sagas.filter((s) => s.backlog > 0 && include(s));
      const queued = stuck.reduce((n, s) => n + s.backlog, 0);
      const which = stuck
        .map((s) => `${s.label}: ${s.backlog}${s.reading ? '' : ", isn't reading"}`)
        .join('; ');

      this.unhandled.logger.error(
        `shutdown timed out after ${timeout}ms with ${this.pending.size} event handler(s) or ` +
          `saga command(s) still running and ${queued} saga event(s) not taken (dropped)` +
          (which ? ` (@Saga ${which})` : ''),
        undefined,
      );
    }
  }

  /** Stops every saga: their streams end and later events no longer reach them. */
  onApplicationShutdown(): void {
    const sagas = this.sagas;

    this.sagas = [];

    for (const saga of sagas) saga.stop();
  }

  private track<T>(run: Promise<T>): Promise<T> {
    this.pending.add(run);
    const done = () => this.pending.delete(run);

    run.then(done, done);

    return run;
  }
}
