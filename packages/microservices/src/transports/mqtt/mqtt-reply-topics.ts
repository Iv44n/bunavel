import type { MqttClient } from './mqtt-package';

/** Default ms a reply topic stays subscribed once no request waits on it. */
export const DEFAULT_REPLY_TOPIC_IDLE = 30_000;

interface Subscription {
  /** Requests waiting on the topic. */
  count: number;
  /** Resolves once the broker acknowledged the subscription. */
  ready: Promise<void>;
  /** Set while no request waits: unsubscribes when it fires. */
  idle?: ReturnType<typeof setTimeout>;
}

/**
 * The reply topics an MQTT client is subscribed to, counted by the requests that wait on
 * each. A topic is subscribed before the first request on it is published (so its reply
 * can't be missed). Once no request waits on it, it stays subscribed for `idleTimeout` ms,
 * so back-to-back requests to one pattern cost no SUBSCRIBE / UNSUBSCRIBE round trips, then
 * is unsubscribed: patterns can be built from data (one per device) and would otherwise
 * pile up.
 */
export class ReplyTopics {
  private readonly topics = new Map<string, Subscription>();
  /** Resolves on the next CONNACK, while disconnected. */
  private up: Promise<void> | undefined;

  constructor(
    private readonly client: MqttClient,
    private readonly idleTimeout = DEFAULT_REPLY_TOPIC_IDLE,
  ) {}

  /** Count one more request on `topic`; resolves once it is subscribed. */
  retain(topic: string): Promise<void> {
    let sub = this.topics.get(topic);

    if (sub) {
      sub.count++;
      clearTimeout(sub.idle);
      sub.idle = undefined;

      return sub.ready;
    }

    // `mqtt` fails a SUBSCRIBE made while disconnected at its next failed reconnect attempt:
    // made once connected instead, it waits for the reconnect (as long as its request does).
    const ready = this.connected().then(
      () =>
        new Promise<void>((resolve, reject) =>
          this.client.subscribe(topic, { qos: 0 }, (error, granted) => {
            const refused = granted?.some((g) => g.qos === 128);

            if (!error && !refused) return resolve();

            // Failed: the next request on it subscribes again.
            if (this.topics.get(topic) === sub) this.topics.delete(topic);

            reject(error ?? new Error(`the broker refused the subscription to "${topic}"`));
          }),
        ),
    );

    sub = { count: 1, ready };
    this.topics.set(topic, sub);

    return ready;
  }

  /** One request less on `topic`: unsubscribed once none waited on it for `idleTimeout` ms. */
  release(topic: string): void {
    const sub = this.topics.get(topic);

    if (!sub || --sub.count > 0) return;

    sub.idle = setTimeout(() => {
      if (this.topics.get(topic) !== sub || sub.count > 0) return;

      this.topics.delete(topic);
      // After its SUBACK, so the UNSUBSCRIBE can't overtake it.
      sub.ready.then(
        () => {
          if (!this.topics.has(topic)) this.client.unsubscribe(topic);
        },
        () => {},
      );
    }, this.idleTimeout);
    // An idle subscription doesn't keep the process alive.
    (sub.idle as { unref?: () => void }).unref?.();
  }

  /** Every topic subscribed, forgetting them and their timers (close() unsubscribes them at once). */
  takeAll(): string[] {
    for (const sub of this.topics.values()) clearTimeout(sub.idle);

    const topics = [...this.topics.keys()];

    this.topics.clear();

    return topics;
  }

  private connected(): Promise<void> {
    if (this.client.connected) return Promise.resolve();

    return (this.up ??= new Promise<void>((resolve) =>
      this.client.once('connect', () => {
        this.up = undefined;
        resolve();
      }),
    ));
  }
}
