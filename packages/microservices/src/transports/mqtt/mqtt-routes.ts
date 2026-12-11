import type { MessageDispatcher } from '../../interfaces/transport.interface';
import { routeFromWire } from '../../utils/transform-pattern';
import type { MqttPacket } from './mqtt-package';
import { matchTopic, stripShared } from './mqtt-wire';

/** Requests remembered to drop their copies (MQTT 3.1.1, overlapping filters), at most. */
export const SEEN_IDS = 4096;
/** ms a request is remembered: a broker sends the copies of a message back to back. */
export const COPY_WINDOW = 1000;

/**
 * Which server route a message goes to, and which of its copies to handle. A broker sends a
 * message once per subscription it matches (`dev/+/state`, `dev/7/state` and `dev/#` all
 * match `dev/7/state`), so the server must handle one copy only. Over MQTT 5 each route is
 * subscribed with an identifier of its own, and only the copy carrying the chosen route's
 * identifier is handled. Without identifiers (MQTT 3.1.1), a request on a topic that more
 * than one of the server's filters matches is handled once per id within COPY_WINDOW ms
 * (ids are only unique per client, so only then, and only briefly). A copy the broker
 * sends again after a lost connection (its dup flag set) counts apart from the first
 * ones. The copies of an event can't be told apart from events published twice, so each
 * copy is handled. Routes that can't overlap (no wildcards, no topic twice) need neither:
 * they go without identifiers, which cost every message an MQTT 5 property to parse.
 */
export class MqttRoutes {
  private readonly exact: Set<string>;
  private readonly ids = new Map<string, number>();
  /** Request keys and when they were first seen, oldest first. */
  private readonly seen = new Map<string, number>();

  constructor(
    readonly routes: readonly string[],
    private readonly dispatcher: MessageDispatcher,
  ) {
    this.exact = new Set(routes);
    routes.forEach((route, i) => this.ids.set(route, i + 1));
    const topics = routes.map(stripShared);

    this.overlap = new Set(topics).size < topics.length || topics.some((t) => /[+#]/.test(t));
  }

  /** Whether one topic may match more than one of the routes (each then sends a copy). */
  readonly overlap: boolean;

  /** The subscription identifier of a route (1-based). */
  idOf(route: string): number {
    return this.ids.get(route)!;
  }

  /**
   * The route a message on `topic` is handled under: its own (an object pattern's JSON,
   * keys sorted), else the first filter that matches it. A request goes to the first of
   * those with a message handler, when one has. A topic no route matches keeps its name,
   * so a request gets the "no handler" reply.
   */
  routeOf(topic: string, request: boolean): string {
    const own = topic.startsWith('{') ? routeFromWire(topic) : topic;
    const candidates = this.exact.has(own) ? [own] : [];

    for (const route of this.routes)
      if (route !== own && matchTopic(stripShared(route), topic)) candidates.push(route);

    if (request) {
      const answering = candidates.find((r) => this.dispatcher.hasMessageHandler?.(r) ?? true);

      if (answering) return answering;
    }

    return candidates[0] ?? topic;
  }

  /** Whether this copy of a message is the one to handle for `route`. */
  isChosenCopy(packet: MqttPacket, route: string, id: unknown): boolean {
    const raw = packet.properties?.subscriptionIdentifier;
    const want = this.ids.get(route);

    if (raw !== undefined && want !== undefined) {
      const ids = Array.isArray(raw) ? raw : [raw];

      if (matchTopic(stripShared(route), packet.topic)) return ids.includes(want);

      // The route's own filter doesn't match the topic as written (an object pattern's JSON
      // written another way): no copy carries its identifier, so the copy of the first route
      // whose filter matches is handled instead.
      const first = this.routes.find((r) => matchTopic(stripShared(r), packet.topic));

      return first !== undefined && ids.includes(this.ids.get(first)!);
    }

    if (id === undefined || !this.overlap) return true;

    // Copies only come for a topic more than one of the subscriptions matches.
    let matching = 0;

    for (const r of this.routes) if (matchTopic(stripShared(r), packet.topic)) matching++;

    if (matching < 2) return true;

    const now = Date.now();

    for (const [key, at] of this.seen) {
      if (now - at < COPY_WINDOW && this.seen.size < SEEN_IDS) break;

      this.seen.delete(key);
    }

    const key = `${packet.dup ? 'd' : 'f'}\u0000${packet.topic}\u0000${typeof id}:${String(id)}`;

    if (this.seen.has(key)) return false;

    this.seen.set(key, now);

    return true;
  }

  /** Requests remembered now (for tests). */
  get remembered(): number {
    return this.seen.size;
  }
}
