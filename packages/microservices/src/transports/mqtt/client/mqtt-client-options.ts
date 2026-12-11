import { DEFAULT_MAX_PACKET_SIZE, MAX_REMAINING_LENGTH } from './mqtt-constants';
import type { OutBuffer } from './mqtt-buffer';
import { writeConnect, type ConnectFields, type ProtocolVersion } from './mqtt-encoder';
import type { MqttProperties } from './mqtt-properties';
import { mqttTarget, type MqttTarget } from './mqtt-target';
import { refuseUnsupported } from './mqtt-unsupported';

/** The connection options the bunavel client reads (named as `mqtt` names them). */
export interface ResolvedMqttOptions {
  protocolVersion: ProtocolVersion;
  clientId: string;
  username?: string;
  password?: string | Uint8Array;
  clean: boolean;
  /** Seconds; 0 turns keep-alive off. */
  keepalive: number;
  /** ms before the first reconnect attempt; 0 turns reconnecting off. */
  reconnectPeriod: number;
  /** The longest wait between attempts, as it doubles. */
  reconnectMaxPeriod: number;
  connectTimeout: number;
  will?: ConnectFields['will'];
  properties?: MqttProperties;
  resubscribe: boolean;
  reconnectOnConnackError: boolean;
  queueQoSZero: boolean;
  /** The largest packet read from the broker (advertised to it over MQTT 5). */
  maxPacketSize: number;
  /** ms to wait for a PINGRESP. Default: the keep-alive interval. */
  pingTimeout?: number;
  [option: string]: unknown;
}

const randomId = (): string =>
  `bunavel_${Buffer.from(crypto.getRandomValues(new Uint8Array(6))).toString('hex')}`;

/** Reads the options as `mqtt.connect(url, options)` takes them, refusing what isn't supported. */
export function resolveOptions(
  url: string,
  options: Record<string, unknown>,
): { target: MqttTarget; resolved: ResolvedMqttOptions } {
  const target = mqttTarget(url, options);
  const version = (options.protocolVersion ?? 4) as number;

  if (version !== 3 && version !== 4 && version !== 5)
    throw new Error(`MQTT: protocolVersion ${version} (expected 3, 4 or 5)`);

  const properties = options.properties as MqttProperties | undefined;

  refuseUnsupported(options);
  const keepalive = Number(options.keepalive ?? 60);

  if (!Number.isInteger(keepalive) || keepalive < 0 || keepalive > 65_535)
    throw new Error(`MQTT: keepalive ${String(options.keepalive)} (expected 0 to 65535 seconds)`);

  const limit = Number(
    options.maxPacketSize ?? properties?.maximumPacketSize ?? DEFAULT_MAX_PACKET_SIZE,
  );

  if (!Number.isInteger(limit) || limit < 16 || limit > MAX_REMAINING_LENGTH + 5)
    throw new Error(`MQTT: maxPacketSize ${limit} (expected 16 to ${MAX_REMAINING_LENGTH + 5})`);

  const reconnectPeriod = Number(options.reconnectPeriod ?? 1000);
  // As mqtt.js: `auth` ('user:pass') and a URL's `?clientId=` are read too, and a session
  // asked to persist needs an id of its own (a random one would never be found again). An
  // empty id, unlike in mqtt.js, goes as it is: the broker decides (MQTT 5 assigns one).
  const auth = typeof options.auth === 'string' ? options.auth.split(/:(.*)/s) : undefined;
  const clientId = (options.clientId as string | undefined) ?? target.clientId;

  if (options.clean === false && clientId === undefined)
    throw new Error('Missing clientId for unclean clients');

  const protocolId = options.protocolId;

  if (protocolId !== undefined && protocolId !== (version === 3 ? 'MQIsdp' : 'MQTT'))
    throw new Error(
      `MQTT: protocolId ${String(protocolId)} doesn't go with protocolVersion ${version}`,
    );

  const resolved: ResolvedMqttOptions = {
    ...options,
    protocolVersion: version,
    clientId: clientId ?? randomId(),
    username: (options.username as string | undefined) ?? auth?.[0] ?? target.username,
    password: (options.password as string | Uint8Array | undefined) ?? auth?.[1] ?? target.password,
    clean: options.clean !== false,
    keepalive,
    reconnectPeriod,
    reconnectMaxPeriod: Number(options.reconnectMaxPeriod ?? Math.max(reconnectPeriod, 5000)),
    connectTimeout: Number(options.connectTimeout ?? 30_000),
    will: options.will as ConnectFields['will'],
    // The packet size this side reads is told to the broker, which then drops bigger ones
    // for this client rather than send them.
    properties: version === 5 ? { ...properties, maximumPacketSize: limit } : undefined,
    resubscribe: options.resubscribe !== false,
    reconnectOnConnackError: options.reconnectOnConnackError === true,
    queueQoSZero: options.queueQoSZero !== false,
    maxPacketSize: limit,
  };

  return { target, resolved };
}

/** Writes the CONNECT packet of these options. */
export function writeConnectOf(out: OutBuffer, o: ResolvedMqttOptions): void {
  const v5 = o.protocolVersion === 5;

  writeConnect(out, {
    protocolVersion: o.protocolVersion,
    clientId: o.clientId,
    clean: o.clean,
    keepalive: o.keepalive,
    username: o.username,
    password: o.password,
    will: o.will && { ...o.will, properties: v5 ? o.will.properties : undefined },
    properties: o.properties,
  });
}
