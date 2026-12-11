import { InCursor, OutBuffer, stringSize, varintSize } from './mqtt-buffer';
import { MqttProtocolError } from './mqtt-constants';

/** MQTT 5 properties, by the names `mqtt` gives them. */
export type MqttProperties = Record<string, unknown>;

const enum Kind {
  Byte,
  Bool,
  U16,
  U32,
  Varint,
  Str,
  Bin,
  Pair,
}

const TABLE: Record<string, readonly [id: number, kind: Kind]> = {
  payloadFormatIndicator: [0x01, Kind.Bool],
  messageExpiryInterval: [0x02, Kind.U32],
  contentType: [0x03, Kind.Str],
  responseTopic: [0x08, Kind.Str],
  correlationData: [0x09, Kind.Bin],
  subscriptionIdentifier: [0x0b, Kind.Varint],
  sessionExpiryInterval: [0x11, Kind.U32],
  assignedClientIdentifier: [0x12, Kind.Str],
  serverKeepAlive: [0x13, Kind.U16],
  authenticationMethod: [0x15, Kind.Str],
  authenticationData: [0x16, Kind.Bin],
  requestProblemInformation: [0x17, Kind.Bool],
  willDelayInterval: [0x18, Kind.U32],
  requestResponseInformation: [0x19, Kind.Bool],
  responseInformation: [0x1a, Kind.Str],
  serverReference: [0x1c, Kind.Str],
  reasonString: [0x1f, Kind.Str],
  receiveMaximum: [0x21, Kind.U16],
  topicAliasMaximum: [0x22, Kind.U16],
  topicAlias: [0x23, Kind.U16],
  maximumQoS: [0x24, Kind.Byte],
  retainAvailable: [0x25, Kind.Bool],
  userProperties: [0x26, Kind.Pair],
  maximumPacketSize: [0x27, Kind.U32],
  wildcardSubscriptionAvailable: [0x28, Kind.Bool],
  subscriptionIdentifiersAvailable: [0x29, Kind.Bool],
  sharedSubscriptionAvailable: [0x2a, Kind.Bool],
};

const BY_ID: Array<readonly [name: string, kind: Kind] | undefined> = [];

for (const [name, [id, kind]] of Object.entries(TABLE)) BY_ID[id] = [name, kind];

const toBytes = (v: unknown): Uint8Array =>
  typeof v === 'string' ? Buffer.from(v) : v instanceof Uint8Array ? v : Buffer.from(String(v));

/** A user property's values, one or several. */
const valuesOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => String(x)) : [String(v)];

/** The largest value of each numeric kind: past it, a value is refused, not truncated. */
const MAX: Partial<Record<Kind, number>> = {
  [Kind.Byte]: 0xff,
  [Kind.U16]: 0xffff,
  [Kind.U32]: 0xffffffff,
  [Kind.Varint]: 268_435_455,
};

function sizeOf(kind: Kind, value: unknown): number {
  const max = MAX[kind];

  if (max !== undefined) {
    const n = Number(value);

    if (!Number.isInteger(n) || n < 0 || n > max)
      throw new Error(`MQTT: a property value of ${String(value)} (expected 0 to ${max})`);
  }

  switch (kind) {
    case Kind.Byte:
    case Kind.Bool:
      return 1;
    case Kind.U16:
      return 2;
    case Kind.U32:
      return 4;
    case Kind.Varint:
      return varintSize(Number(value));
    case Kind.Str:
      return stringSize(String(value));
    case Kind.Bin:
      return 2 + toBytes(value).length;
    case Kind.Pair:
      throw new Error('unreachable');
  }
}

/**
 * The bytes the properties take, without their length prefix. Unknown names throw; undefined
 * values are left out.
 */
export function propertiesSize(props: MqttProperties | undefined): number {
  if (!props) return 0;

  let size = 0;

  for (const name in props) {
    const value = props[name];

    if (value === undefined) continue;

    const entry = TABLE[name];

    if (!entry) throw new Error(`MQTT: unknown MQTT 5 property "${name}"`);

    const [, kind] = entry;

    if (kind === Kind.Pair) {
      for (const [key, v] of Object.entries(value as Record<string, unknown>))
        for (const one of valuesOf(v)) size += 1 + stringSize(key) + stringSize(one);
    } else if (Array.isArray(value)) {
      for (const one of value) size += 1 + sizeOf(kind, one);
    } else size += 1 + sizeOf(kind, value);
  }

  return size;
}

function writeOne(out: OutBuffer, id: number, kind: Kind, value: unknown): void {
  out.u8(id);

  switch (kind) {
    case Kind.Byte:
      return out.u8(Number(value));
    case Kind.Bool:
      return out.u8(value ? 1 : 0);
    case Kind.U16:
      return out.u16(Number(value));
    case Kind.U32:
      return out.u32(Number(value));
    case Kind.Varint:
      return out.varint(Number(value));

    case Kind.Str: {
      const s = String(value);

      return out.str(s, Buffer.byteLength(s));
    }

    case Kind.Bin:
      return out.bin(toBytes(value));
  }
}

/** Writes the properties with their length prefix (`size` from propertiesSize()). */
export function writeProperties(
  out: OutBuffer,
  props: MqttProperties | undefined,
  size: number,
): void {
  out.varint(size);

  if (!props || size === 0) return;

  for (const name in props) {
    const value = props[name];

    if (value === undefined) continue;

    const [id, kind] = TABLE[name]!;

    if (kind === Kind.Pair) {
      for (const [key, v] of Object.entries(value as Record<string, unknown>))
        for (const one of valuesOf(v)) {
          out.u8(id);
          out.str(key, Buffer.byteLength(key));
          out.str(one, Buffer.byteLength(one));
        }
    } else if (Array.isArray(value)) {
      for (const one of value) writeOne(out, id, kind, one);
    } else writeOne(out, id, kind, value);
  }
}

/**
 * Reads a property list (its length first) at the cursor. Unknown identifiers, and a
 * property given twice where only one is allowed, are malformed.
 */
export function readProperties(cur: InCursor): MqttProperties | undefined {
  const length = cur.varint();

  if (length === 0) return undefined;

  const end = cur.at + length;

  if (end > cur.end) throw new MqttProtocolError('a malformed packet (properties overrun it)');

  const sub = new InCursor(cur.buf, cur.at, end);
  const props: MqttProperties = {};

  while (sub.at < end) {
    const id = sub.varint();
    const entry = BY_ID[id];

    if (!entry) throw new MqttProtocolError(`a malformed packet (unknown property ${id})`);

    const [name, kind] = entry;

    if (kind === Kind.Pair) {
      const key = sub.str();
      const value = sub.str();
      const pairs = (props.userProperties ??= {}) as Record<string, string | string[]>;
      const had = pairs[key];

      pairs[key] = had === undefined ? value : Array.isArray(had) ? [...had, value] : [had, value];
      continue;
    }

    const value = readOne(sub, kind);

    if (name === 'subscriptionIdentifier' && props[name] !== undefined) {
      const had = props[name];

      props[name] = Array.isArray(had) ? [...had, value] : [had, value];
    } else if (props[name] !== undefined)
      throw new MqttProtocolError(`a malformed packet (property ${name} twice)`);
    else props[name] = value;
  }

  cur.at = end;

  return props;
}

function readOne(cur: InCursor, kind: Kind): unknown {
  switch (kind) {
    case Kind.Byte:
      return cur.u8();
    case Kind.Bool:
      return cur.u8() !== 0;
    case Kind.U16:
      return cur.u16();
    case Kind.U32:
      return cur.u32();
    case Kind.Varint:
      return cur.varint();
    case Kind.Str:
      return cur.str();
    case Kind.Bin:
      return cur.bin();
    case Kind.Pair:
      throw new Error('unreachable');
  }
}
