import { OutBuffer, stringSize, varintSize } from './mqtt-buffer';
import { MAX_REMAINING_LENGTH } from './mqtt-constants';
import { propertiesSize, writeProperties, type MqttProperties } from './mqtt-properties';

export type ProtocolVersion = 3 | 4 | 5;

export interface ConnectFields {
  protocolVersion: ProtocolVersion;
  clientId: string;
  clean: boolean;
  keepalive: number;
  username?: string;
  password?: string | Uint8Array;
  will?: {
    topic: string;
    payload: string | Uint8Array;
    qos?: number;
    retain?: boolean;
    properties?: MqttProperties;
  };
  properties?: MqttProperties;
}

export interface PublishFields {
  topic: string;
  payload: string | Uint8Array;
  qos: number;
  retain: boolean;
  dup: boolean;
  id: number;
  properties?: MqttProperties;
}

export interface SubscriptionFields {
  topic: string;
  qos: number;
  nl?: boolean;
  rap?: boolean;
  rh?: number;
}

/** Writes the fixed header: the first byte, and the Remaining Length. */
function header(out: OutBuffer, first: number, remaining: number): void {
  if (remaining > MAX_REMAINING_LENGTH) throw new Error('MQTT: a packet over 256 MB');

  out.ensure(1 + varintSize(remaining) + remaining);
  out.u8(first);
  out.varint(remaining);
}

const bytesOf = (v: string | Uint8Array): Uint8Array =>
  typeof v === 'string' ? Buffer.from(v) : v;

export function writeConnect(out: OutBuffer, c: ConnectFields): void {
  const v5 = c.protocolVersion === 5;
  const name = c.protocolVersion === 3 ? 'MQIsdp' : 'MQTT';

  if (c.password !== undefined && c.username === undefined && !v5)
    throw new Error('MQTT 3.1.1: a password needs a username');

  const password = c.password === undefined ? undefined : bytesOf(c.password);
  const willPayload = c.will ? bytesOf(c.will.payload) : undefined;
  const propSize = v5 ? propertiesSize(c.properties) : 0;
  const willPropSize = v5 && c.will ? propertiesSize(c.will.properties) : 0;
  let remaining = stringSize(name) + 1 + 1 + 2 + stringSize(c.clientId);

  if (v5) remaining += varintSize(propSize) + propSize;

  if (c.will) {
    if (v5) remaining += varintSize(willPropSize) + willPropSize;

    remaining += stringSize(c.will.topic) + 2 + willPayload!.length;
  }

  if (c.username !== undefined) remaining += stringSize(c.username);

  if (password) remaining += 2 + password.length;

  let flags = c.clean ? 0x02 : 0;

  if (c.will) {
    flags |= 0x04 | ((c.will.qos ?? 0) << 3);

    if (c.will.retain) flags |= 0x20;
  }

  if (password) flags |= 0x40;

  if (c.username !== undefined) flags |= 0x80;

  header(out, 0x10, remaining);
  out.str(name, name.length);
  out.u8(c.protocolVersion);
  out.u8(flags);
  out.u16(c.keepalive);

  if (v5) writeProperties(out, c.properties, propSize);

  out.str(c.clientId, Buffer.byteLength(c.clientId));

  if (c.will) {
    if (v5) writeProperties(out, c.will.properties, willPropSize);

    out.str(c.will.topic, Buffer.byteLength(c.will.topic));
    out.bin(willPayload!);
  }

  if (c.username !== undefined) out.str(c.username, Buffer.byteLength(c.username));

  if (password) out.bin(password);
}

/** Bytes the whole PUBLISH takes, and the parts measured on the way, to write it. */
export interface PublishSize {
  total: number;
  remaining: number;
  topicBytes: number;
  payloadBytes: number;
  propSize: number;
}

export function publishSize(p: PublishFields, v5: boolean): PublishSize {
  const topicBytes = Buffer.byteLength(p.topic);
  const payloadBytes =
    typeof p.payload === 'string' ? Buffer.byteLength(p.payload) : p.payload.length;
  const propSize = v5 ? propertiesSize(p.properties) : 0;
  const remaining =
    2 +
    topicBytes +
    (p.qos > 0 ? 2 : 0) +
    (v5 ? varintSize(propSize) + propSize : 0) +
    payloadBytes;

  return {
    total: 1 + varintSize(remaining) + remaining,
    remaining,
    topicBytes,
    payloadBytes,
    propSize,
  };
}

export function writePublish(
  out: OutBuffer,
  p: PublishFields,
  v5: boolean,
  size: PublishSize,
): void {
  const first = 0x30 | (p.dup ? 0x08 : 0) | (p.qos << 1) | (p.retain ? 1 : 0);

  header(out, first, size.remaining);
  out.str(p.topic, size.topicBytes);

  if (p.qos > 0) out.u16(p.id);

  if (v5) writeProperties(out, p.properties, size.propSize);

  out.payload(p.payload, size.payloadBytes);
}

/**
 * PUBACK, PUBREC, PUBREL or PUBCOMP. Over MQTT 5 the reason code goes only when it isn't 0
 * (Success), as the spec allows.
 */
export function writeAck(out: OutBuffer, type: number, id: number, v5: boolean, reason = 0): void {
  const first = (type << 4) | (type === 6 ? 0x02 : 0);
  const withReason = v5 && reason !== 0;

  header(out, first, withReason ? 3 : 2);
  out.u16(id);

  if (withReason) out.u8(reason);
}

export function writeSubscribe(
  out: OutBuffer,
  id: number,
  subs: readonly SubscriptionFields[],
  v5: boolean,
  properties?: MqttProperties,
): void {
  const propSize = v5 ? propertiesSize(properties) : 0;
  let remaining = 2 + (v5 ? varintSize(propSize) + propSize : 0);

  for (const s of subs) remaining += stringSize(s.topic) + 1;

  header(out, 0x82, remaining);
  out.u16(id);

  if (v5) writeProperties(out, properties, propSize);

  for (const s of subs) {
    out.str(s.topic, Buffer.byteLength(s.topic));
    let options = s.qos;

    if (v5) {
      if (s.nl) options |= 0x04;

      if (s.rap) options |= 0x08;

      options |= (s.rh ?? 0) << 4;
    }

    out.u8(options);
  }
}

export function writeUnsubscribe(
  out: OutBuffer,
  id: number,
  topics: readonly string[],
  v5: boolean,
  properties?: MqttProperties,
): void {
  const propSize = v5 ? propertiesSize(properties) : 0;
  let remaining = 2 + (v5 ? varintSize(propSize) + propSize : 0);

  for (const t of topics) remaining += stringSize(t);

  header(out, 0xa2, remaining);
  out.u16(id);

  if (v5) writeProperties(out, properties, propSize);

  for (const t of topics) out.str(t, Buffer.byteLength(t));
}

export function writePingreq(out: OutBuffer): void {
  header(out, 0xc0, 0);
}

/**
 * DISCONNECT; over MQTT 5 with its reason code when it isn't 0 (Normal disconnection), or
 * when it has properties.
 */
export function writeDisconnect(
  out: OutBuffer,
  v5: boolean,
  reason = 0,
  properties?: MqttProperties,
): void {
  const propSize = v5 ? propertiesSize(properties) : 0;

  if (v5 && propSize > 0) {
    header(out, 0xe0, 1 + varintSize(propSize) + propSize);
    out.u8(reason);
    writeProperties(out, properties, propSize);
  } else if (v5 && reason !== 0) {
    header(out, 0xe0, 1);
    out.u8(reason);
  } else header(out, 0xe0, 0);
}
