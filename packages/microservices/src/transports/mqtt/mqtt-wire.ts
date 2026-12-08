import type { WritePacket } from '../../interfaces/packet.interface';

/** A topic's length is encoded in two bytes. */
export const MQTT_MAX_TOPIC_LENGTH = 65535;
const REPLY_SUFFIX = '/reply';
const SHARED_PREFIX = '$share/';
const REPLY_KEYS = new Set(['id', 'err', 'response', 'isDisposed', 'status']);

/** The topic a request's replies are published on. */
export const replyTopic = (topic: string): string => `${topic}${REPLY_SUFFIX}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A payload as JSON, or as its text when it isn't JSON. */
export function parsePayload(payload: Buffer): unknown {
  const text = payload.toString();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** `$share/<group>/<filter>` as the filter the messages arrive under. */
export const stripShared = (filter: string): string =>
  filter.startsWith(SHARED_PREFIX) ? filter.split('/').slice(2).join('/') : filter;

/**
 * Whether a topic filter matches a topic: `+` is one level, a final `#` the rest (the
 * parent level included). Topics starting with `$` don't match a leading wildcard.
 */
export function matchTopic(filter: string, topic: string): boolean {
  if (topic.startsWith('$') && (filter[0] === '#' || filter[0] === '+')) return false;
  const want = filter.split('/');
  const got = topic.split('/');
  for (let i = 0; i < want.length; i++) {
    const level = want[i]!;
    if (level === '#') return i === want.length - 1;
    if (got[i] === undefined) return false;
    if (level !== '+' && level !== got[i]) return false;
  }
  return want.length === got.length;
}

/**
 * A reply a server published on a topic one of its own `#` filters matches: it carries an
 * id and no pattern, on a `/reply` topic no handler asks for by name.
 */
export function isOwnReply(topic: string, value: unknown, routes: readonly string[]): boolean {
  return (
    topic.endsWith(REPLY_SUFFIX) &&
    isRecord(value) &&
    value.id !== undefined &&
    value.pattern === undefined &&
    !routes.some((route) => {
      const filter = stripShared(route);
      return filter.endsWith(REPLY_SUFFIX) && matchTopic(filter, topic);
    })
  );
}

/**
 * A received message as a packet routed to `route`. A message that isn't a packet (no
 * pattern and no data: another system published it) is an event whose data is the whole
 * message.
 */
export function toRequest(
  value: unknown,
  route: string,
): { pattern: string; data: unknown; id?: unknown } {
  if (isRecord(value) && (value.pattern !== undefined || value.data !== undefined))
    return value.id === undefined
      ? { pattern: route, data: value.data }
      : { pattern: route, data: value.data, id: value.id };
  return { pattern: route, data: value };
}

/**
 * A reply as a packet. One that isn't a reply packet (it has other keys: a responder of
 * another system) is the whole, final response.
 */
export function toReply(value: unknown): WritePacket {
  if (isRecord(value)) {
    const keys = Object.keys(value);
    if (keys.length > 0 && keys.every((key) => REPLY_KEYS.has(key))) return value as WritePacket;
  }
  const id = isRecord(value) ? (value.id as WritePacket['id']) : undefined;
  return { id, response: value, isDisposed: true };
}

/**
 * Throws when a topic can't be published to: it holds a wildcard or U+0000 (the broker
 * would close the connection every request shares), or is longer than MQTT allows.
 */
export function assertPublishTopic(topic: string): void {
  if (topic.includes('+') || topic.includes('#') || topic.includes('\u0000'))
    throw new Error(`MQTT: "${topic}" is not a topic name: it holds a wildcard (+ or #) or U+0000`);
  assertTopicLength(topic);
}

export function assertTopicLength(topic: string): void {
  const length = Buffer.byteLength(topic);
  if (length > MQTT_MAX_TOPIC_LENGTH)
    throw new Error(
      `MQTT: the topic is ${length} bytes long, past the ${MQTT_MAX_TOPIC_LENGTH} bytes MQTT allows`,
    );
}
