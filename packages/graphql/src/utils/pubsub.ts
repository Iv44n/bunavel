type Subscriber = {
  queue: unknown[];
  wake: ((result: IteratorResult<unknown>) => void) | undefined;
  done: boolean;
};

export interface PubSubOptions {
  /**
   * Events kept for a subscriber that reads slower than they are published; past it the
   * oldest are dropped (default 1000).
   */
  bufferSize?: number;
}

/**
 * In-process publish/subscribe for subscriptions: a @Subscription method returns
 * `pubSub.subscribe('commentAdded')`, a mutation calls `pubSub.publish('commentAdded', {...})`.
 * Typed by an event map. One process only: across instances, publish from a shared bus
 * (Redis pub/sub) into it.
 *
 *   const pubSub = new PubSub<{ commentAdded: { commentAdded: Comment } }>();
 */
export class PubSub<Events extends Record<string, unknown> = Record<string, unknown>> {
  private readonly subscribers = new Map<keyof Events, Set<Subscriber>>();
  private readonly bufferSize: number;

  constructor(options: PubSubOptions = {}) {
    const size = options.bufferSize ?? 1000;

    if (!(Number.isInteger(size) && size > 0))
      throw new TypeError(`PubSub: bufferSize must be a positive integer, got ${size}`);

    this.bufferSize = size;
  }

  /** Delivers `payload` to every current subscriber of `trigger`; returns how many there were. */
  publish<K extends keyof Events>(trigger: K, payload: Events[K]): number {
    const set = this.subscribers.get(trigger);

    if (!set) return 0;

    for (const sub of set) {
      if (sub.wake) {
        const wake = sub.wake;

        sub.wake = undefined;
        wake({ done: false, value: payload });
      } else {
        sub.queue.push(payload);

        if (sub.queue.length > this.bufferSize) sub.queue.shift();
      }
    }

    return set.size;
  }

  /** How many subscribers `trigger` has. */
  subscriberCount(trigger: keyof Events): number {
    return this.subscribers.get(trigger)?.size ?? 0;
  }

  /**
   * The events of one trigger, or of several, from now on. Returning the iterator (graphql-js
   * does when the client unsubscribes) removes the subscriber at once, even mid-wait.
   */
  subscribe<K extends keyof Events>(triggers: K | readonly K[]): AsyncIterableIterator<Events[K]> {
    const list = (Array.isArray(triggers) ? triggers : [triggers]) as K[];
    const sub: Subscriber = { queue: [], wake: undefined, done: false };

    for (const t of list) {
      let set = this.subscribers.get(t);

      if (!set) this.subscribers.set(t, (set = new Set()));

      set.add(sub);
    }

    const end = (): IteratorResult<Events[K]> => {
      if (!sub.done) {
        sub.done = true;
        sub.queue.length = 0;

        for (const t of list) {
          const set = this.subscribers.get(t);

          set?.delete(sub);

          if (set?.size === 0) this.subscribers.delete(t);
        }

        const wake = sub.wake;

        sub.wake = undefined;
        wake?.({ done: true, value: undefined });
      }

      return { done: true, value: undefined };
    };

    return {
      next: () => {
        if (sub.done) return Promise.resolve({ done: true, value: undefined });

        if (sub.queue.length > 0)
          return Promise.resolve({ done: false, value: sub.queue.shift() as Events[K] });

        return new Promise((resolve) => {
          sub.wake = resolve as (result: IteratorResult<unknown>) => void;
        });
      },
      return: () => Promise.resolve(end()),
      throw: (error?: unknown) => {
        end();

        return Promise.reject(error);
      },
      [Symbol.asyncIterator]() {
        return this;
      },
    };
  }

  /** The same as subscribe(), by the name graphql-subscriptions uses. */
  asyncIterableIterator<K extends keyof Events>(
    triggers: K | readonly K[],
  ): AsyncIterableIterator<Events[K]> {
    return this.subscribe(triggers);
  }
}
