/** A QoS level of MQTT: at most once (0), at least once (1), exactly once (2). */
export type MqttQoS = 0 | 1 | 2;

/** Options of one subscription (MQTT 5 adds `nl`, `rap` and `rh`). */
export interface MqttSubscribeOptions {
  /** Default 0. */
  qos: MqttQoS;
  /** No local: don't receive what this connection publishes itself. */
  nl?: boolean;
  /** Retain as published. */
  rap?: boolean;
  /** Retain handling: 0 send retained messages on subscribe, 1 only on a new subscription, 2 never. */
  rh?: number;
  properties?: Record<string, unknown>;
}

/**
 * Options of one published message: the QoS, the retain flag, and the MQTT 5 properties
 * (`userProperties`, `contentType`, `messageExpiryInterval`...).
 */
export interface MqttPublishOptions {
  qos?: MqttQoS;
  retain?: boolean;
  dup?: boolean;
  properties?: MqttPublishProperties;
}

export interface MqttPublishProperties {
  /** MQTT 5 user properties: a name and one value, or several values, each. */
  userProperties?: Record<string, string | string[]>;
  contentType?: string;
  messageExpiryInterval?: number;
  payloadFormatIndicator?: boolean;
  responseTopic?: string;
  correlationData?: Buffer;
  [property: string]: unknown;
}

/** The MQTT client a transport connects with. */
export type MqttClientKind = 'bunavel' | 'mqtt.js';

/**
 * The MQTT transport's options: the connection options of the `mqtt` package's `connect()`
 * (bunavel's client takes the same), passed through as they are, plus the transport's own
 * (`client`, `url`, `subscribeOptions`, `userProperties`, `maxConnectionAttempts`...). The
 * common ones are typed here; any other option is passed on too.
 */

export interface MqttTransportOptions {
  /**
   * The MQTT client: `'mqtt.js'` (the `mqtt` package: `bun add mqtt`; it also speaks `ws://`
   * and `wss://` and MQTT 5 AUTH) or `'bunavel'` (bunavel's own, on Bun.connect: MQTT 3.1.1
   * and 5 over TCP and TLS, no package needed; it refuses WebSockets and MQTT 5 enhanced
   * authentication). Default: MQTT_CLIENT, else `'mqtt.js'`.
   */
  client?: MqttClientKind;
  /**
   * Broker URL (`mqtt://`, `mqtts://`; `ws://`, `wss://` with `client: 'mqtt.js'`). Default:
   * MQTT_URL, else `mqtt://localhost:1883`.
   */
  url?: string;
  /** Server: options of every subscription it makes. Default `{ qos: 0 }`. */
  subscribeOptions?: MqttSubscribeOptions;
  /**
   * Client: MQTT 5 user properties set on every message it sends (an MqttRecord's own win,
   * key by key). Needs `protocolVersion: 5`.
   */
  userProperties?: Record<string, string | string[]>;
  /**
   * Client: ms a reply topic stays subscribed once no request waits on it, so back-to-back
   * requests to one pattern don't subscribe and unsubscribe each time. Default 30_000.
   */
  replyTopicIdleTimeout?: number;
  /**
   * Native wire: each client's replies come on a topic of its own, `<replyPrefix>/r/<id>`, and
   * a server publishes replies only under `<replyPrefix>/r/`, so clients and servers must
   * agree on it (and an ACL can keep each client to its own). Default `'b'`; `<id>` is 8 random
   * characters.
   */
  replyPrefix?: string;
  /**
   * Server: connection attempts `listen()` makes before it rejects. Default: no limit (it
   * keeps trying; `close()` stops it), or 1 with `reconnectPeriod: 0`. Once connected it
   * reconnects as `reconnectPeriod` says, regardless.
   */
  maxConnectionAttempts?: number;
  /**
   * 4 (MQTT 3.1.1), 3 (3.1), or 5 (MQTT 5: user properties and the other properties). Default:
   * 4, except on the native wire with a codec other than JSON: 5, whose content type tells a
   * codec mismatch apart at once.
   */
  protocolVersion?: 3 | 4 | 5;
  /** Default: a random id (`bunavel_...` on bunavel's client, `mqttjs_...` on mqtt.js). */
  clientId?: string;
  username?: string;
  password?: string | Buffer;
  /** Start a clean session (default true): the broker keeps no subscriptions or messages across connections. */
  clean?: boolean;
  /** Seconds between pings. Default 60. */
  keepalive?: number;
  /** ms between reconnect attempts; 0 turns reconnecting off. Default 1000. */
  reconnectPeriod?: number;
  /** ms to wait for the broker's CONNACK. Default 30_000. */
  connectTimeout?: number;
  /** The last will, published by the broker when this connection is lost. */
  will?: {
    topic: string;
    payload: string | Buffer;
    qos?: MqttQoS;
    retain?: boolean;
    properties?: Record<string, unknown>;
  };
  /** MQTT 5 CONNECT properties (`sessionExpiryInterval`, `receiveMaximum`...). */
  properties?: Record<string, unknown>;
  /** TLS, for `mqtts://`. */
  ca?: string | Buffer | Array<string | Buffer>;
  cert?: string | Buffer | Array<string | Buffer>;
  key?: string | Buffer | Array<string | Buffer>;
  rejectUnauthorized?: boolean;
  /** Any other `connect()` option of `mqtt`. */
  [option: string]: unknown;
}
