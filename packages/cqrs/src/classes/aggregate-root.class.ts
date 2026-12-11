import type { IEvent } from '../interfaces/message.interface';
import { messageClassOf } from '../utils/message-class.util';

const RESOLVED = Promise.resolve();

export interface ApplyOptions {
  /** Replaying a stored event: it isn't recorded or published, only its handler runs. */
  fromHistory?: boolean;
  /** Don't call the aggregate's `on<EventName>` method. */
  skipHandler?: boolean;
}

/**
 * An event-sourced aggregate. `apply(event)` records the event and calls the aggregate's
 * `on<EventClassName>(event)` method, which changes its state. `commit()` publishes the
 * recorded events once the aggregate is merged with the EventBus
 * (`eventPublisher.mergeObjectContext(aggregate)` or `mergeClassContext(Class)`).
 *
 *   class Order extends AggregateRoot {
 *     status = 'new';
 *     pay() { this.apply(new OrderPaid(this.id)); }
 *     onOrderPaid() { this.status = 'paid'; }
 *   }
 */
export abstract class AggregateRoot<E extends IEvent = IEvent> {
  #events: E[] = [];
  #autoCommit = false;

  /** When true, `apply()` publishes each event at once instead of recording it. */
  get autoCommit(): boolean {
    return this.#autoCommit;
  }
  set autoCommit(value: boolean) {
    this.#autoCommit = value;
  }

  /** Publishes one event. Does nothing until merged with the EventBus. */
  publish(_event: E): unknown {
    return undefined;
  }

  /** Publishes several events. Does nothing until merged with the EventBus. */
  publishAll(_events: E[]): unknown {
    return undefined;
  }

  /**
   * Publishes the recorded events (with `publishAll`) and clears them. Resolves once the
   * EventBus's handlers for them settle; never rejects because of a handler. If
   * `publishAll` throws, the events are kept and the promise rejects.
   */
  commit(): Promise<void> {
    if (this.#events.length === 0) return RESOLVED;

    const events = this.#events;

    this.#events = [];
    let published: unknown;

    try {
      published = this.publishAll(events);
    } catch (error) {
      // Nothing was published: put the batch back (before anything applied since).
      this.#events = [...events, ...this.#events];

      return Promise.reject(error);
    }

    return Promise.resolve(published).then(() => undefined);
  }

  /** Drops the recorded events without publishing them. */
  uncommit(): void {
    this.#events = [];
  }

  /** The events recorded since the last commit or uncommit (a copy). */
  getUncommittedEvents(): E[] {
    return [...this.#events];
  }

  /** Rebuilds state from stored events: each one's handler runs, nothing is recorded. */
  loadFromHistory(history: Iterable<E>): void {
    for (const event of history) this.apply(event, true);
  }

  /**
   * Records the event (or publishes it at once with `autoCommit`) and calls
   * `on<EventClassName>(event)` if the aggregate has one. `true` (or `{ fromHistory }`)
   * replays a stored event: only the handler runs.
   */
  apply<T extends E>(event: T, options?: boolean | ApplyOptions): void {
    const { fromHistory = false, skipHandler = false } =
      typeof options === 'boolean' ? { fromHistory: options } : (options ?? {});

    messageClassOf(event, 'event'); // a bad event fails here, not later in commit()

    if (!fromHistory) {
      if (this.#autoCommit) void this.publish(event);
      else this.#events.push(event);
    }

    if (skipHandler) return;

    const handler = this.getEventHandler(event);

    if (handler) handler.call(this, event);
  }

  /** The method `apply()` calls for an event: `on<EventClassName>`, if it is a function. */
  protected getEventHandler(event: E): ((event: E) => unknown) | undefined {
    const handler = (this as Record<string, unknown>)[`on${this.getEventName(event)}`];

    return typeof handler === 'function' ? (handler as (event: E) => unknown) : undefined;
  }

  /** The event's class name. */
  protected getEventName(event: E): string {
    const ctor: unknown = Object.getPrototypeOf(event)?.constructor;

    return typeof ctor === 'function' ? ctor.name : '';
  }
}
