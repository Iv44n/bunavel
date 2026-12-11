/**
 * Helpers of the bunavel MQTT client's conformance suites. Brokers come from
 * TEST_MQTT_CONFORMANCE, `name=url` pairs: `mosquitto=mqtt://127.0.0.1:11931,emqx=mqtt://127.0.0.1:11932`.
 */
import { BunavelMqttClient } from '../../packages/microservices/src/transports/mqtt/client/bunavel-mqtt-client';
import type { PublishPacket } from '../../packages/microservices/src/transports/mqtt/client/mqtt-packets';
import { tcpProxy } from './tcp-proxy';

export const BROKERS: Array<{ name: string; url: string }> = (
  process.env.TEST_MQTT_CONFORMANCE ?? ''
)
  .split(',')
  .filter(Boolean)
  .map((pair) => {
    const at = pair.indexOf('=');

    return { name: pair.slice(0, at), url: pair.slice(at + 1) };
  });

export const VERSIONS = [4, 5] as const;
export type Version = (typeof VERSIONS)[number];

const opened: Array<{ close(): Promise<void> }> = [];

export async function closeAll(): Promise<void> {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
}

/** Topics of a test's own. */
export const namespace = () => `cf${crypto.randomUUID().slice(0, 8)}`;

export interface Watched {
  client: BunavelMqttClient;
  messages: PublishPacket[];
  errors: Array<Error & { code?: unknown }>;
  events: string[];
}

/** A client (not waited on), its messages, errors and lifecycle events recorded. */
export function open(url: string, options: Record<string, unknown> = {}): Watched {
  const client = new BunavelMqttClient(url, { reconnectPeriod: 50, ...options });
  const w: Watched = { client, messages: [], errors: [], events: [] };

  client.on('message', (_t, _p, packet) => w.messages.push(packet as PublishPacket));
  client.on('error', (e) => w.errors.push(e));

  for (const e of ['connect', 'offline', 'close', 'reconnect'] as const)
    client.on(e, () => w.events.push(e));

  opened.push({ close: () => client.endAsync(true) });

  return w;
}

/** A client, once connected. */
export async function connected(
  url: string,
  options: Record<string, unknown> = {},
): Promise<Watched> {
  const w = open(url, options);

  await next(w.client, 'connect');

  return w;
}

/** The next `event` of `client`, within `ms`. */
export function next<T = unknown>(client: BunavelMqttClient, event: string, ms = 5000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${event} within ${ms}ms`)), ms);

    client.once(event, (value: T) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

export const subscribe = (
  c: BunavelMqttClient,
  topic: string | string[],
  opts: Record<string, unknown> = { qos: 1 },
) =>
  new Promise<Array<{ topic: string; qos: number }>>((resolve, reject) =>
    c.subscribe(topic, opts, (e, granted) => (e ? reject(e) : resolve(granted ?? []))),
  );

export const publish = (
  c: BunavelMqttClient,
  topic: string,
  payload: string | Uint8Array,
  opts: Record<string, unknown> = {},
) =>
  new Promise<void>((resolve, reject) =>
    c.publish(topic, payload, opts, (e) => (e ? reject(e) : resolve())),
  );

export async function until(check: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;

  while (!check()) {
    if (Date.now() > end) throw new Error(`condition not met within ${ms}ms`);

    await Bun.sleep(10);
  }
}

/** A TCP proxy to `url`'s broker (drop, stop, start, hold, release), stopped by closeAll(). */
export async function proxyTo(url: string) {
  const { hostname, port } = new URL(url);
  const p = await tcpProxy(hostname, Number(port || 1883));

  opened.push({ close: async () => p.stop() });

  return p;
}

/** Payloads of the messages on `topic`. */
export const payloads = (w: Watched, topic: string) =>
  w.messages.filter((m) => m.topic === topic).map((m) => m.payload.toString());
