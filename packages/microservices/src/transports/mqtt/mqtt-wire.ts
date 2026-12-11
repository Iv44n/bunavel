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
 * A reply a server published on a topic one of its own `#` filters matches: no pattern, on a
 * `/reply` topic (with an id) or, native, a client's `<replyPrefix>/r/` topic, that no handler
 * asks for by name.
 */
export function isOwnReply(
  topic: string,
  value: unknown,
  routes: readonly string[],
  replyPrefix?: string,
): boolean {
  const clientTopic = replyPrefix !== undefined ? `${replyPrefix}/r/` : undefined;
  const onClientTopic = clientTopic !== undefined && topic.startsWith(clientTopic);

  if (!onClientTopic && !topic.endsWith(REPLY_SUFFIX)) return false;

  return (
    isRecord(value) &&
    (value.id !== undefined || onClientTopic) &&
    value.pattern === undefined &&
    !routes.some((route) => {
      const filter = stripShared(route);
      const named = onClientTopic ? filter.startsWith(clientTopic) : filter.endsWith(REPLY_SUFFIX);

      return named && matchTopic(filter, topic);
    })
  );
}

/** A reply packet's shape: only reply keys, with a response, an error or the end flag. */
export const isReplyShaped = (value: unknown): boolean =>
  isRecord(value) &&
  Object.keys(value).every((key) => REPLY_KEYS.has(key)) &&
  ('response' in value || 'err' in value || 'isDisposed' in value);

/**
 * A received message as a packet routed to `route`. A message that isn't a packet (no
 * pattern and no data: another system published it) is an event whose data is the whole
 * message.
 */
export function toRequest(
  value: unknown,
  route: string,
): { pattern: string; data: unknown; id?: unknown; headers?: Record<string, string> } {
  if (isRecord(value) && (value.pattern !== undefined || value.data !== undefined)) {
    // The trace context and request id a bunavel client added (see ReadPacket.headers).
    const headers = isRecord(value.headers) ? (value.headers as Record<string, string>) : undefined;

    return value.id === undefined
      ? { pattern: route, data: value.data, headers }
      : { pattern: route, data: value.data, id: value.id, headers };
  }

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

/** Whether a topic can be published to (see assertPublishTopic). */
export function isPublishTopic(topic: string): boolean {
  try {
    assertPublishTopic(topic);

    return true;
  } catch {
    return false;
  }
}

export function assertTopicLength(topic: string): void {
  const length = Buffer.byteLength(topic);

  if (length > MQTT_MAX_TOPIC_LENGTH)
    throw new Error(
      `MQTT: the topic is ${length} bytes long, past the ${MQTT_MAX_TOPIC_LENGTH} bytes MQTT allows`,
    );
}
