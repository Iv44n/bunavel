/*
 * A transport connects on bunavel's own MQTT client (client: 'bunavel', the default), which
 * needs no package, or on `mqtt` (client: 'mqtt.js'), an optional peer loaded with import()
 * the first time a server or client connects on it. The shapes below are what the transport
 * uses of an MQTT client: both clients have them. This package typechecks without `mqtt`
 * installed.
 */
import type {
  MqttClientKind,
  MqttPublishOptions,
  MqttSubscribeOptions,
  MqttTransportOptions,
} from '../../interfaces/mqtt-options.interface';
import { RpcConnectionError } from '../../exceptions/client.errors';
import { CLOSE_FLUSH_TIMEOUT, MQTT_DEFAULT_URL } from '../../microservices.constants';
import { BunavelMqttClient } from './client/bunavel-mqtt-client';
import { withSessionExpiry } from './mqtt-session-expiry';

/** A PUBLISH packet as `mqtt` hands it to a `message` listener. */
export interface MqttPacket {
  cmd: 'publish';
  topic: string;
  payload: Buffer | string;
  qos: 0 | 1 | 2;
  retain: boolean;
  dup: boolean;
  messageId?: number;
  /** MQTT 5 properties (`userProperties`, `contentType`...). */
  properties?: { userProperties?: Record<string, string | string[]>; [key: string]: unknown };
}

export interface MqttGrant {
  topic: string;
  /** 128: the broker refused the subscription. */
  qos: number;
}

type Callback = (error?: Error | null) => void;

/** `mqtt`'s MqttClient: the part the transport uses. */
export interface MqttClient {
  readonly connected: boolean;
  readonly reconnecting: boolean;
  readonly disconnecting: boolean;
  options: {
    resubscribe?: boolean;
    reconnectPeriod?: number;
    manualConnect?: boolean;
    [key: string]: unknown;
  };
  /** Starts the first connection of a client made with manualConnect. */
  connect?(): unknown;
  on(event: 'connect' | 'reconnect' | 'offline' | 'close' | 'end', listener: () => void): this;
  on(event: 'error', listener: (error: Error & { code?: string | number }) => void): this;
  on(
    event: 'message',
    listener: (topic: string, payload: Buffer, packet: MqttPacket) => void,
  ): this;
  once(event: 'connect', listener: () => void): this;
  off(event: string, listener: (...args: never[]) => void): this;
  removeAllListeners(event?: string): this;
  publish(
    topic: string,
    message: string | Buffer,
    options: MqttPublishOptions,
    callback: Callback,
  ): this;
  subscribe(
    topic: string | string[],
    options: MqttSubscribeOptions,
    callback: (error: Error | null, granted?: MqttGrant[]) => void,
  ): this;
  unsubscribe(topic: string | string[], callback?: Callback): this;
  endAsync(force?: boolean): Promise<void>;
  /** The CONNACK of the current connection (MQTT 5: its properties). */
  readonly connackPacket?: {
    sessionPresent?: boolean;
    properties?: { subscriptionIdentifiersAvailable?: boolean | number };
  };
  /** The socket. */
  readonly stream?: { destroy(): void };
  emit(event: 'outgoingEmpty'): boolean;
}

export interface MqttPackage {
  connect(url: string, options: Record<string, unknown>): MqttClient;
}

let loaded: Promise<MqttPackage> | undefined;

/** Loads `mqtt` (once), with an error naming it when it isn't installed. */
export function loadMqtt(): Promise<MqttPackage> {
  return (loaded ??= (async () => {
    try {
      // @ts-ignore optional peer, may not be installed
      const pkg = (await import('mqtt')) as Partial<MqttPackage> & { default?: MqttPackage };

      return typeof pkg.connect === 'function' ? (pkg as MqttPackage) : pkg.default!;
    } catch (error) {
      throw new Error('The MQTT transport needs mqtt: bun add mqtt', { cause: error });
    }
  })().catch((error: unknown) => {
    loaded = undefined;
    throw error;
  }));
}

/** The MQTT client a transport uses: `options.client`, else MQTT_CLIENT, else `'bunavel'`. */
export function clientKind(options: MqttTransportOptions): MqttClientKind {
  const kind = options.client ?? process.env.MQTT_CLIENT ?? 'bunavel';

  if (kind !== 'bunavel' && kind !== 'mqtt.js')
    throw new Error(`MQTT: client "${kind}" (expected 'bunavel' or 'mqtt.js')`);

  return kind;
}

/**
 * Starts connecting, with the options as `mqtt` takes them, minus the transport's own: on
 * bunavel's own client (`client: 'bunavel'`, the default), which takes the same options, or on
 * `mqtt` (`client: 'mqtt.js'`).
 */
export async function openMqtt(
  options: MqttTransportOptions,
  defaults: Record<string, unknown> = {},
): Promise<MqttClient> {
  const kind = clientKind(options);
  const {
    url,
    client: _client,
    subscribeOptions: _subscribe,
    userProperties: _userProperties,
    maxConnectionAttempts: _attempts,
    replyTopicIdleTimeout: _idle,
    replyPrefix: _replyPrefix,
    ...connectOptions
  } = options;
  const given = url ?? process.env.MQTT_URL;
  const merged = withSessionExpiry({ ...defaults, ...connectOptions });

  // No URL: bunavel's client reads `protocol`, `host` and `port`, else mqtt://localhost:1883.
  // It connects once firstConnect() has its listeners on (manualConnect), so a connect that
  // fails at once (bad TLS material) is seen.
  if (kind === 'bunavel')
    return new BunavelMqttClient(given ?? '', { ...merged, manualConnect: true });

  const mqtt = await loadMqtt();

  return mqtt.connect(given ?? MQTT_DEFAULT_URL, merged);
}

/**
 * Resolves on the client's first CONNACK (starting a client made with manualConnect). Rejects once `attempts` connection attempts have
 * failed (each ends in a `close`; -1: never), or when the client is ended meanwhile.
 */
export function firstConnect(
  client: MqttClient,
  attempts: number,
  lastError: () => Error | undefined,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let failed = 0;

    const done = () => {
      client.off('connect', onConnect);
      client.off('close', onClose);
      client.off('end', onEnd);
    };

    const onConnect = () => {
      done();
      resolve();
    };

    const onClose = () => {
      if (attempts < 0 || ++failed < attempts) return;

      done();
      reject(lastError() ?? new Error('the connection closed'));
    };

    const onEnd = () => {
      done();
      reject(new Error('the client was closed before it connected'));
    };

    client.on('connect', onConnect);
    client.on('close', onClose);
    client.on('end', onEnd);

    // A client made with manualConnect starts now, its listeners on.
    if (client.options.manualConnect === true) client.connect?.();
  });
}

/**
 * Ends a client: at once when `force`, else once the broker acknowledged what is in flight
 * (QoS 1 and 2), waiting at most `timeout` ms for that.
 */
export async function endClient(
  client: MqttClient,
  force: boolean,
  timeout = CLOSE_FLUSH_TIMEOUT,
): Promise<void> {
  const ended = client.endAsync(force).catch(() => {});

  if (!force && (await bounded(ended, timeout)) === TIMED_OUT)
    // `mqtt` ends once nothing waits for an acknowledgement: give up waiting (a second
    // endAsync() would return at once without ending anything).
    client.emit('outgoingEmpty');

  // A broker gone silent may never close its end after the DISCONNECT: drop the socket.
  if ((await bounded(ended, timeout / 2)) === TIMED_OUT) client.stream?.destroy();
}

const TIMED_OUT = Symbol('timed out');

/** `promise`, or TIMED_OUT once `ms` passed. */
export async function bounded<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      promise,
      new Promise<typeof TIMED_OUT>((resolve) => (timer = setTimeout(resolve, ms, TIMED_OUT))),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Unsubscribes, waiting for the UNSUBACK at most `ms` (a silent broker never sends it). */
export async function unsubscribeBounded(
  client: MqttClient,
  topics: string[],
  ms = CLOSE_FLUSH_TIMEOUT,
): Promise<void> {
  await bounded(new Promise<void>((resolve) => client.unsubscribe(topics, () => resolve())), ms);
}

/** Errors of a broker that isn't reachable (yet): expected while reconnecting. */
export const isUnreachable = (error: { code?: string | number }): boolean =>
  error.code === 'ECONNREFUSED' ||
  error.code === 'ENOTFOUND' ||
  error.code === 'ENETUNREACH' ||
  error.code === 'EHOSTUNREACH' ||
  error.code === 'ETIMEDOUT' ||
  error.code === 'ECONNRESET' ||
  error.code === 'EPIPE';

export const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

/** A publish that failed, as the RpcConnectionError the caller gets. */
export const publishError = (error: unknown): RpcConnectionError =>
  error instanceof RpcConnectionError
    ? error
    : new RpcConnectionError(`Could not publish: ${asError(error).message}`, { cause: error });
