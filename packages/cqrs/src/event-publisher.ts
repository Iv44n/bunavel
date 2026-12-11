import { inject } from '@bunavel/core';
import type { AggregateRoot } from './classes/aggregate-root.class';
import { EventBus } from './event-bus';
import type { IEvent } from './interfaces/message.interface';

/** Any aggregate, whatever events it applies (the parts merging replaces). */
type Mergeable = Pick<AggregateRoot<never>, 'publish' | 'publishAll'>;
type AggregateClass = abstract new (...args: never[]) => Mergeable;

/** Connects aggregates to the EventBus, so their `commit()` publishes. */
export class EventPublisher {
  private readonly eventBus = inject(EventBus);

  /** Makes this aggregate instance publish through the EventBus. Returns the same object. */
  mergeObjectContext<T extends Mergeable>(object: T): T {
    const bus = this.eventBus;

    // Non-enumerable: Object.keys(), JSON and spreads see only the aggregate's state.
    Object.defineProperties(object, {
      publish: { value: (event: IEvent) => bus.publish(event), writable: true, configurable: true },
      publishAll: {
        value: (events: IEvent[]) => bus.publishAll(events),
        writable: true,
        configurable: true,
      },
    });

    return object;
  }

  /**
   * A subclass of `metatype` whose instances publish through the EventBus (same name,
   * same constructor). `instanceof metatype` still holds.
   */
  mergeClassContext<T extends AggregateClass>(metatype: T): T {
    if (typeof metatype !== 'function')
      throw new TypeError('mergeClassContext() takes an AggregateRoot subclass');

    const bus = this.eventBus;
    const Base = metatype as unknown as new (...args: unknown[]) => AggregateRoot<never>;
    const Merged = class extends Base {
      override publish(event: IEvent): unknown {
        return bus.publish(event);
      }
      override publishAll(events: IEvent[]): unknown {
        return bus.publishAll(events);
      }
    };

    Object.defineProperty(Merged, 'name', { value: metatype.name });

    return Merged as unknown as T;
  }
}
