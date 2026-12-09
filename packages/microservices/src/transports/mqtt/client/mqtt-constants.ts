/** Control packet types (the high nibble of the first byte). */
export const CONNECT = 1;
export const CONNACK = 2;
export const PUBLISH = 3;
export const PUBACK = 4;
export const PUBREC = 5;
export const PUBREL = 6;
export const PUBCOMP = 7;
export const SUBSCRIBE = 8;
export const SUBACK = 9;
export const UNSUBSCRIBE = 10;
export const UNSUBACK = 11;
export const PINGREQ = 12;
export const PINGRESP = 13;
export const DISCONNECT = 14;
export const AUTH = 15;

/** The largest Remaining Length a variable byte integer can carry (4 bytes). */
export const MAX_REMAINING_LENGTH = 268_435_455;
/** Largest packet read when none is configured: bigger ones are a protocol error. */
export const DEFAULT_MAX_PACKET_SIZE = 16 * 1024 * 1024;

/** The reasons of MQTT 5 reason codes, and of MQTT 3.1.1 CONNACK return codes (1-5). */
export const REASONS: Readonly<Record<number, string>> = {
  1: 'Unacceptable protocol version',
  2: 'Identifier rejected',
  3: 'Server unavailable',
  4: 'Bad username or password',
  5: 'Not authorized',
  16: 'No matching subscribers',
  17: 'No subscription existed',
  128: 'Unspecified error',
  129: 'Malformed Packet',
  130: 'Protocol Error',
  131: 'Implementation specific error',
  132: 'Unsupported Protocol Version',
  133: 'Client Identifier not valid',
  134: 'Bad User Name or Password',
  135: 'Not authorized',
  136: 'Server unavailable',
  137: 'Server busy',
  138: 'Banned',
  139: 'Server shutting down',
  140: 'Bad authentication method',
  141: 'Keep Alive timeout',
  142: 'Session taken over',
  143: 'Topic Filter invalid',
  144: 'Topic Name invalid',
  145: 'Packet identifier in use',
  146: 'Packet Identifier not found',
  147: 'Receive Maximum exceeded',
  148: 'Topic Alias invalid',
  149: 'Packet too large',
  150: 'Message rate too high',
  151: 'Quota exceeded',
  152: 'Administrative action',
  153: 'Payload format invalid',
  154: 'Retain not supported',
  155: 'QoS not supported',
  156: 'Use another server',
  157: 'Server moved',
  158: 'Shared Subscriptions not supported',
  159: 'Connection rate exceeded',
  160: 'Maximum connect time',
  161: 'Subscription Identifiers not supported',
  162: 'Wildcard Subscriptions not supported',
};

export const reasonOf = (code: number): string => REASONS[code] ?? `reason code ${code}`;

/** An error carrying an MQTT reason code (or a CONNACK return code) as its `code`. */
export class MqttReasonError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
    this.name = 'MqttReasonError';
  }
}

/** The bytes from the broker break the protocol: the connection is dropped. */
export class MqttProtocolError extends Error {
  constructor(
    message: string,
    /** The MQTT 5 DISCONNECT reason code it is answered with. */
    readonly reasonCode = 0x81,
  ) {
    super(message);
    this.name = 'MqttProtocolError';
  }
}
