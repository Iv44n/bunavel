import type { TCPSocketListenOptions } from 'bun';
import { connectAsync, type IPublishPacket, type MqttClient as RawClient } from 'mqtt';
import { Bunavel, type ModuleImport } from 'bunavel';
import {
  Transport,
  createClient,
  type ClientProxy,
  type MicroserviceApplication,
  type MqttTransportOptions,
} from 'bunavel/microservices';
import { captureLogs } from './microservices-helpers';
import { tcpProxy } from './tcp-proxy';

export const MQTT_URL = process.env.TEST_MQTT_URL;

if (process.env.TEST_REQUIRE_SERVICES && !MQTT_URL)
  throw new Error('TEST_MQTT_URL is required when TEST_REQUIRE_SERVICES is set');

/** Topic names under a namespace of their own, so parallel runs against one broker don't cross. */
export function namespace(prefix: string) {
  const ns = `${prefix}${crypto.randomUUID().slice(0, 8)}`;

  return { ns, t: (name: string) => `${ns}/${name}` };
}

const opened: Array<{ close(): Promise<void> }> = [];

/** Closes what the helpers opened (call it in afterEach). */
export async function closeOpened(): Promise<void> {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
}

/** Closed by closeOpened(). */
export function track<T extends { close(): Promise<void> }>(value: T): T {
  opened.push(value);

  return value;
}

/** A microservice on the broker (not listening yet), closed by closeOpened(). */
export async function mqttServer(
  root: ModuleImport,
  options: MqttTransportOptions = {},
): Promise<{ app: MicroserviceApplication; logs: ReturnType<typeof captureLogs> }> {
  const app = await Bunavel.createMicroservice(root, {
    transport: Transport.MQTT,
    options: { url: MQTT_URL, ...options },
  });
  const logs = captureLogs();

  app.logger = logs.logger;

  return { app: track(app), logs };
}

/** A listening microservice on the broker. */
export async function startMqtt(root: ModuleImport, options: MqttTransportOptions = {}) {
  const started = await mqttServer(root, options);

  await started.app.listen();

  return started;
}

export function mqttClient(options: MqttTransportOptions = {}, timeout?: number): ClientProxy {
  return track(
    createClient({ transport: Transport.MQTT, options: { url: MQTT_URL, ...options }, timeout }),
  );
}

/** A plain `mqtt` client on the broker. */
export async function raw(protocolVersion: 4 | 5 = 4): Promise<RawClient> {
  const client = await connectAsync(MQTT_URL!, { protocolVersion });

  track({ close: () => client.endAsync() });

  return client;
}

/** Subscribes a raw client to `topic` and collects what arrives there. */
export async function collect(client: RawClient, topic: string) {
  const got: Array<{ value: unknown; packet: IPublishPacket }> = [];

  client.on('message', (on, payload, packet) => {
    if (on === topic) got.push({ value: JSON.parse(payload.toString()), packet });
  });
  await client.subscribeAsync(topic, { qos: 1 });

  return got;
}

/** A TCP proxy to the broker, for outages; stopped by closeOpened(). */
export async function brokerProxy() {
  const { hostname, port } = new URL(MQTT_URL!);
  const p = await tcpProxy(hostname, Number(port || 1883));

  track({ close: async () => p.stop() });

  return p;
}

/**
 * A CONNACK answering `connect` (its first chunk) in its protocol version: over MQTT 5 with
 * an empty property list, and a 3.1.1 return code as the MQTT 5 reason code it stands for.
 */
function connack(connect: Uint8Array, code: number): Uint8Array {
  // Fixed header (2 bytes: these CONNECTs are short), protocol name (6), then the level.
  if (connect[8] !== 5) return new Uint8Array([0x20, 2, 0, code]);

  const v5: Record<number, number> = { 1: 0x84, 2: 0x85, 3: 0x88, 4: 0x86, 5: 0x87 };

  return new Uint8Array([0x20, 3, 0, v5[code] ?? code, 0]);
}

/** A broker of its own on 127.0.0.1: `onConnect(n)` gives the CONNACK return code of the n-th CONNECT. */
export function fakeBroker(onConnect: (n: number) => number, answerPings = true) {
  let connects = 0;
  const sockets = new Set<{ end(): void }>();
  const server = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      open: (s) => void sockets.add(s),
      close: (s) => void sockets.delete(s),
      data(s, data) {
        const type = data[0]! >> 4;

        if (type === 1) s.write(connack(data, onConnect(++connects)));
        else if (type === 12 && answerPings) s.write(new Uint8Array([0xd0, 0]));
      },
    },
  });

  track({ close: async () => void server.stop(true) });

  return {
    url: `mqtt://127.0.0.1:${server.port}`,
    get connects() {
      return connects;
    },
    /** Drop every connection. */
    drop: () => sockets.forEach((s) => s.end()),
  };
}

/** A broker that answers CONNECT, then goes silent, and never closes its end of a connection. */
export function silentBroker() {
  const server = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    allowHalfOpen: true,
    socket: {
      data(s: { write(b: Uint8Array): number }, data: Uint8Array) {
        if (data[0]! >> 4 === 1) s.write(connack(data, 0));
      },
      end() {},
    },
    // Not in Bun's types: keep the socket open after the client's FIN.
  } as unknown as TCPSocketListenOptions<undefined>);

  track({ close: async () => void server.stop(true) });

  return `mqtt://127.0.0.1:${server.port}`;
}

export const errorOf = (p: PromiseLike<unknown>) =>
  Promise.resolve(p).then(
    () => undefined,
    (e: unknown) => e,
  );
