import { InCursor } from './mqtt-buffer';
import { MqttProtocolError } from './mqtt-constants';
import { readProperties, type MqttProperties } from './mqtt-properties';

/** A PUBLISH from the broker, shaped as `mqtt` hands it over. */
export interface PublishPacket {
  cmd: 'publish';
  topic: string;
  payload: Buffer;
  qos: 0 | 1 | 2;
  retain: boolean;
  dup: boolean;
  messageId?: number;
  properties?: MqttProperties & { userProperties?: Record<string, string | string[]> };
}

export interface ConnackPacket {
  cmd: 'connack';
  sessionPresent: boolean;
  /** MQTT 5's reason code, or MQTT 3.1.1's return code. */
  reasonCode: number;
  returnCode: number;
  properties?: MqttProperties;
  /** An MQTT 3.1.1 CONNACK, read over MQTT 5: the broker doesn't speak version 5. */
  v311?: boolean;
}

/** MQTT 5's reason code "Unsupported Protocol Version". */
const UNSUPPORTED_PROTOCOL_VERSION = 0x84;

export interface AckPacket {
  cmd: 'puback' | 'pubrec' | 'pubrel' | 'pubcomp';
  messageId: number;
  reasonCode: number;
  properties?: MqttProperties;
}

export interface SubackPacket {
  cmd: 'suback' | 'unsuback';
  messageId: number;
  /** One reason code per topic (MQTT 3.1.1 UNSUBACK has none). */
  granted: number[];
  properties?: MqttProperties;
}

export interface DisconnectPacket {
  cmd: 'disconnect';
  reasonCode: number;
  properties?: MqttProperties;
}

export type IncomingPacket =
  | PublishPacket
  | ConnackPacket
  | AckPacket
  | SubackPacket
  | DisconnectPacket
  | { cmd: 'pingresp' }
  | { cmd: 'auth' };

const ACKS = ['puback', 'pubrec', 'pubrel', 'pubcomp'] as const;

/**
 * Decodes a framed packet the broker sent (see PacketReader). Packets only a client sends
 * (CONNECT, SUBSCRIBE...) and anything out of bounds are MqttProtocolError.
 */
export function decodePacket(
  first: number,
  buf: Buffer,
  start: number,
  end: number,
  v5: boolean,
): IncomingPacket {
  const type = first >> 4;
  const cur = new InCursor(buf, start, end);

  switch (type) {
    case 3:
      return decodePublish(first, cur, v5);
    case 4:
    case 5:
    case 6:

    case 7: {
      const messageId = cur.u16();
      const reasonCode = v5 && cur.left > 0 ? cur.u8() : 0;
      const properties = v5 && cur.left > 0 ? readProperties(cur) : undefined;

      done(cur);

      return { cmd: ACKS[type - 4]!, messageId, reasonCode, properties };
    }

    case 2: {
      const flags = cur.u8();

      if (flags & 0xfe) throw new MqttProtocolError('a malformed CONNACK (flags)');

      const code = cur.u8();

      // A 3.1.1 CONNACK (no properties) to an MQTT 5 CONNECT: a broker refusing version 5.
      if (v5 && cur.left === 0)
        return {
          cmd: 'connack',
          sessionPresent: false,
          reasonCode: UNSUPPORTED_PROTOCOL_VERSION,
          returnCode: code,
          v311: true,
        };

      const properties = v5 ? readProperties(cur) : undefined;

      done(cur);

      return {
        cmd: 'connack',
        sessionPresent: (flags & 1) === 1,
        reasonCode: code,
        returnCode: code,
        properties,
      };
    }

    case 9:

    case 11: {
      const messageId = cur.u16();
      const properties = v5 ? readProperties(cur) : undefined;
      const granted: number[] = [];

      while (cur.left > 0) granted.push(cur.u8());

      if (type === 9 && granted.length === 0)
        throw new MqttProtocolError('a malformed SUBACK (no reason codes)');

      return { cmd: type === 9 ? 'suback' : 'unsuback', messageId, granted, properties };
    }

    case 13:
      done(cur);

      return { cmd: 'pingresp' };

    case 14: {
      if (!v5) throw new MqttProtocolError('a DISCONNECT from the broker over MQTT 3.1.1');

      const reasonCode = cur.left > 0 ? cur.u8() : 0;
      const properties = cur.left > 0 ? readProperties(cur) : undefined;

      done(cur);

      return { cmd: 'disconnect', reasonCode, properties };
    }

    case 15:
      if (!v5) throw new MqttProtocolError('an AUTH packet over MQTT 3.1.1');

      return { cmd: 'auth' };
    default:
      throw new MqttProtocolError(`a packet of type ${type}, which only a client sends`, 0x82);
  }
}

function decodePublish(first: number, cur: InCursor, v5: boolean): PublishPacket {
  const qos = ((first >> 1) & 3) as 0 | 1 | 2;
  const topic = cur.str();
  let messageId: number | undefined;

  if (qos > 0) {
    messageId = cur.u16();

    if (messageId === 0) throw new MqttProtocolError('a malformed PUBLISH (packet id 0)');
  }

  const properties = v5 ? readProperties(cur) : undefined;

  return {
    cmd: 'publish',
    topic,
    payload: cur.buf.subarray(cur.at, cur.end),
    qos,
    retain: (first & 1) === 1,
    dup: (first & 8) === 8,
    messageId,
    properties,
  };
}

/** Bytes left past what the packet holds are malformed. */
function done(cur: InCursor): void {
  if (cur.left !== 0) throw new MqttProtocolError('a malformed packet (trailing bytes)');
}
