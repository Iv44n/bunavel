import { globMatch, globMatchOnAnyRedis } from './redis-glob';

/** The channels a Redis server replies on: `<channel>.reply`. */
export const REPLY_SUFFIX = '.reply';

/** Default longest channel a request may come on through a wildcard subscription. */
export const DEFAULT_MAX_WILDCARD_CHANNEL_LENGTH = 1024;

/** What one delivery (a message through one pattern) leads to. */
export type WildcardDecision =
  /** Nothing: another pattern answers it, or it is not for a handler. */
  | { kind: 'skip' }
  /** Refused: logged, not answered. */
  | { kind: 'refuse'; reason: string }
  /** Dispatched: a request this pattern answers, an event, or both. */
  | {
      kind: 'dispatch';
      packets: unknown[];
      /** Several patterns may answer it (Redis builds disagree): a duplicate is expected. */
      uncertain?: boolean;
    };

type Raw = { id?: unknown; pattern?: unknown; data?: unknown };

/**
 * Routing for `wildcards: true`, where every handler pattern is PSUBSCRIBEd as a glob and a
 * message is handled under the pattern it matched. Redis delivers a message once per
 * pattern it matches, so each delivery is decided on its own, the same way whichever
 * pattern it came through:
 * - a request is answered by one pattern only: the channel's own message handler if it has
 *   one, else the first message-handler pattern (in the order the handlers were declared)
 *   that matches it, else the first pattern that matches it (which answers that no handler
 *   takes it). Every event-only pattern matching it gets it as an event. "Matches" is
 *   Redis's own rule, ported (redis-glob.ts); a pattern Redis delivered through but the
 *   port says doesn't match answers too, so a request is never left unanswered on the
 *   port's word;
 * - an event runs the handlers of every pattern it matches, once each;
 * - a reply this server published on `<channel>.reply` that a pattern also matches is
 *   skipped (unless the pattern itself ends in `.reply`), and so is any packet without a
 *   pattern through a `.reply` pattern: answering it would publish on `.reply.reply`, which
 *   the pattern matches again;
 * - a ControlPacket (an id, no pattern) is passed on as it is;
 * - a request on a channel longer than `maxChannelLength` (the sender picks the channel,
 *   and every reply goes to a copy of it) is refused, unless it is the pattern itself.
 */
export class RedisWildcardRouter {
  /**
   * Per channel (a bounded cache): the pattern answering its requests, or `uncertain`
   * where whether a pattern matches depends on the Redis build (a non-ASCII range).
   */
  private readonly answerers = new Map<string, { answerer?: string; uncertain: boolean }>();

  constructor(
    /** The handler patterns, in the order they were declared. */
    private readonly routes: readonly string[],
    private readonly hasMessageHandler: (route: string) => boolean,
    private readonly maxChannelLength: number,
    /** Channels whose answering pattern is kept (they are chosen by senders). */
    private readonly cacheSize = 10_000,
  ) {}

  decide(subscription: string, channel: string, raw: unknown): WildcardDecision {
    if (typeof raw !== 'object' || raw === null) return { kind: 'dispatch', packets: [raw] };

    const packet = raw as Raw;
    const viaReplies = subscription.endsWith(REPLY_SUFFIX);

    if (packet.pattern === undefined) {
      if (channel.endsWith(REPLY_SUFFIX)) return { kind: 'skip' };

      return { kind: 'dispatch', packets: [packet] };
    }

    if (packet.id === undefined)
      return { kind: 'dispatch', packets: [{ ...packet, pattern: subscription }] };

    const limit = this.maxChannelLength;

    if (channel !== subscription && limit > 0 && channel.length > limit)
      return {
        kind: 'refuse',
        reason: `a request on a channel of ${channel.length} characters (maxWildcardChannelLength ${limit})`,
      };

    const request = { ...packet, pattern: subscription };
    // An event-only pattern gets every request it matches as an event.
    const event =
      !viaReplies && !this.hasMessageHandler(subscription)
        ? { pattern: subscription, data: packet.data }
        : undefined;
    const packets: unknown[] = event ? [event] : [];
    // The one answer (no handler taking it, if no message handler matches). Redis delivered
    // it through this pattern, so it matches: should the matcher say otherwise, it is wrong
    // about this channel, and this pattern answers too (the id's duplicate check settles it).
    const misjudged = subscription !== channel && !globMatch(subscription, channel);
    const { answerer, uncertain } = this.answerersOf(channel);
    // Unsure which patterns Redis delivers through: every message pattern it did answers.
    const answers =
      answerer === subscription ||
      ((misjudged || uncertain) && this.hasMessageHandler(subscription));

    if (answers) packets.push(request);

    if (packets.length === 0) return { kind: 'skip' };

    return uncertain ? { kind: 'dispatch', packets, uncertain } : { kind: 'dispatch', packets };
  }

  private answerersOf(channel: string): { answerer?: string; uncertain: boolean } {
    const cached = this.answerers.get(channel);

    if (cached) return cached;

    let uncertain = false;
    let unsureAnswerer = false;
    const matching = this.routes.filter((r) => {
      if (r === channel) return true;

      const match = globMatchOnAnyRedis(r, channel);

      if (match === 'unsure') {
        uncertain = true;

        if (this.hasMessageHandler(r)) unsureAnswerer = true;
      }

      return match === true;
    });
    const answerer =
      matching.find((r) => r === channel && this.hasMessageHandler(r)) ??
      matching.find((r) => this.hasMessageHandler(r)) ??
      // "No handler takes it" only if no message pattern may take it on some Redis.
      (unsureAnswerer ? undefined : matching[0]);
    const entry = { answerer, uncertain };

    if (this.answerers.size >= this.cacheSize) this.answerers.clear();

    this.answerers.set(channel, entry);

    return entry;
  }
}
