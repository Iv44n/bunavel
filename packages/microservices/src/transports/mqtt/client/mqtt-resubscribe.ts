import type { SubscriptionFields } from './mqtt-encoder';
import type { MqttProperties } from './mqtt-properties';
import type { Op } from './mqtt-session';

const noop = () => {};

/**
 * The subscriptions to make again after a reconnect that didn't resume the session: each
 * topic with its options, and the MQTT 5 properties (a subscription identifier) of the
 * SUBSCRIBE it came in. Those that shared a SUBSCRIBE share one again.
 */
export class Resubscriptions {
  private readonly topics = new Map<
    string,
    { sub: SubscriptionFields; properties: MqttProperties | undefined }
  >();

  /** Bumped by each remove(): a SUBSCRIBE remembers it, to tell an unsubscribe since. */
  clock = 0;
  /** When each topic was last removed (by the clock), while a SUBSCRIBE is waiting. */
  private readonly removedAt = new Map<string, number>();
  /** SUBSCRIBEs sent and not yet answered: removals matter only to them. */
  private waiting = 0;

  /** A SUBSCRIBE goes out: the clock now, to pass to settled(). */
  started(): number {
    this.waiting++;

    return this.clock;
  }

  /** A SUBSCRIBE was answered (or failed): with none waiting, no removal matters any more. */
  settled(): void {
    if (--this.waiting <= 0) {
      this.waiting = 0;
      this.removedAt.clear();
    }
  }

  add(subs: readonly SubscriptionFields[], properties: MqttProperties | undefined): void {
    for (const sub of subs) this.topics.set(sub.topic, { sub, properties });
  }

  remove(topics: readonly string[]): void {
    this.clock++;

    for (const topic of topics) {
      this.topics.delete(topic);

      if (this.waiting > 0) this.removedAt.set(topic, this.clock);
    }
  }

  /** Whether `topic` was removed after the clock read `since`. */
  removedSince(topic: string, since: number): boolean {
    return (this.removedAt.get(topic) ?? 0) > since;
  }

  /** The SUBSCRIBEs to send, none waited on. */
  ops(): Op[] {
    const groups = new Map<MqttProperties | undefined, SubscriptionFields[]>();

    for (const { sub, properties } of this.topics.values()) {
      const group = groups.get(properties);

      if (group) group.push(sub);
      else groups.set(properties, [sub]);
    }

    return [...groups].map(([properties, subs]) => ({
      kind: 'subscribe' as const,
      subs,
      properties,
      cb: noop,
    }));
  }
}
