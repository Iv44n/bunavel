import {
  RMQ_MAX_SHORT_STRING_LENGTH,
  RMQ_SEPARATOR,
  RMQ_WILDCARD_ALL,
  RMQ_WILDCARD_SINGLE,
} from './rmq.constants';

/** Whether a pattern has `*` or `#` in it. */
export const isWildcardPattern = (pattern: string): boolean =>
  pattern.includes(RMQ_WILDCARD_ALL) || pattern.includes(RMQ_WILDCARD_SINGLE);

/**
 * Whether a topic pattern (`orders.*`, `audit.#`) matches a routing key, as RabbitMQ (and
 * Nest's ServerRMQ) match them: `*` is one word, `#` zero or more. One pass per segment,
 * keeping which prefixes of the key match so far; a key longer than AMQP allows matches
 * nothing.
 */
export function matchRmqPattern(pattern: string, routingKey: string): boolean {
  if (routingKey.length > RMQ_MAX_SHORT_STRING_LENGTH) return false;
  // The broker splits an empty key into no words at all, so "#" and "#.#" match it.
  const patternSegments = pattern ? pattern.split(RMQ_SEPARATOR) : [];
  const keySegments = routingKey ? routingKey.split(RMQ_SEPARATOR) : [];
  const n = keySegments.length;
  // matched[j]: the pattern segments read so far match the key's first j segments.
  let matched = [true, ...keySegments.map(() => false)];
  for (const segment of patternSegments) {
    const all = segment === RMQ_WILDCARD_ALL;
    const next = [all && matched[0]!];
    for (let j = 1; j <= n; j++) {
      next[j] = all
        ? matched[j]! || next[j - 1]!
        : matched[j - 1]! && (segment === RMQ_WILDCARD_SINGLE || segment === keySegments[j - 1]);
    }
    if (!next.includes(true)) return false;
    matched = next;
  }
  return matched[n]!;
}
