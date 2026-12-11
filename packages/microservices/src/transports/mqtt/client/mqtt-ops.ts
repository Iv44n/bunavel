import type { SubscriptionFields } from './mqtt-encoder';
import { propertiesSize, type MqttProperties } from './mqtt-properties';
import type { Callback, Op } from './mqtt-session';

export interface PublishOptions {
  qos?: number;
  retain?: boolean;
  dup?: boolean;
  properties?: MqttProperties;
  /** Called once a QoS 1 or 2 message is kept for sending (mqtt.js's store). */
  cbStorePut?: () => void;
}

export interface SubscribeOptions {
  qos?: number;
  nl?: boolean;
  rap?: boolean;
  rh?: number;
  properties?: MqttProperties;
}

const WILDCARD = /[+#]/;
/** A topic's length goes in two bytes. */
const MAX_TOPIC = 65_535;
const TOPIC_TOO_LONG = 'MQTT: a topic over 65535 bytes';

/** Whether a topic filter is well formed (a shared one's group included). */
function validFilter(filter: string): boolean {
  const levels = filter.split('/');

  for (let i = 0; i < levels.length; i++) {
    const level = levels[i]!;

    if (level === '+') continue;

    if (level === '#') return i === levels.length - 1;

    if (WILDCARD.test(level)) return false;
  }

  return true;
}

/** The error of MQTT 5 properties that can't be encoded (an unknown name...), if any. */
export function propertiesError(properties: MqttProperties | undefined): Error | undefined {
  if (properties === undefined) return undefined;

  try {
    propertiesSize(properties);

    return undefined;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

/** A PUBLISH to send, or the error of a bad topic or QoS. */
export function publishOp(
  topic: string,
  message: string | Uint8Array,
  opts: PublishOptions,
  cb: Callback,
  v5: boolean,
): Op | Error {
  const qos = opts.qos ?? 0;

  if (typeof topic !== 'string' || topic.length === 0 || WILDCARD.test(topic))
    return new Error(`Invalid topic ${String(topic)}`);

  if (Buffer.byteLength(topic) > MAX_TOPIC) return new Error(TOPIC_TOO_LONG);

  if (qos !== 0 && qos !== 1 && qos !== 2) return new Error(`Invalid QoS ${String(qos)}`);

  const bad = v5 ? propertiesError(opts.properties) : undefined;

  if (bad) return bad;

  const payload =
    typeof message === 'string' || message instanceof Uint8Array ? message : String(message);

  return {
    kind: 'publish',
    fields: {
      topic,
      payload,
      qos,
      retain: opts.retain === true,
      dup: qos > 0 && opts.dup === true,
      id: 0,
      properties: v5 ? opts.properties : undefined,
    },
    cb,
  };
}

/** The subscriptions of a SUBSCRIBE, or the error of a bad topic filter. */
export function subscriptions(
  topics: readonly string[],
  opts: SubscribeOptions,
): SubscriptionFields[] | Error {
  if (topics.length === 0 || topics.some((t) => typeof t !== 'string' || t.length === 0))
    return new Error(`Invalid topic ${topics.join(', ')}`);

  if (topics.some((t) => Buffer.byteLength(t) > MAX_TOPIC)) return new Error(TOPIC_TOO_LONG);

  // As mqtt.js validates them: `#` last and alone in its level, `+` alone in its level.
  const bad = topics.find((t) => !validFilter(t));

  if (bad !== undefined) return new Error(`Invalid topic ${bad}`);

  const qos = opts.qos ?? 0;

  if (qos !== 0 && qos !== 1 && qos !== 2) return new Error(`Invalid QoS ${String(qos)}`);

  if (opts.rh !== undefined && opts.rh !== 0 && opts.rh !== 1 && opts.rh !== 2)
    return new Error(`Invalid retain handling ${String(opts.rh)}`);

  return topics.map((topic) => ({
    topic,
    qos: opts.qos ?? 0,
    nl: opts.nl,
    rap: opts.rap,
    rh: opts.rh,
  }));
}
