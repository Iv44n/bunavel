/**
 * Shared by the codec suites (test/microservices-codec*.test.ts): codecs that a peer without
 * them can't read, a module with a request, a paced stream and an event, and its servers.
 */
import { Bunavel, Controller, Module } from 'bunavel';
import {
  EventPattern,
  MessagePattern,
  NatsContext,
  RmqContext,
  type BinaryCodec,
  type Codec,
  type MicroserviceOptions,
  type TextCodec,
} from 'bunavel/microservices';
import { captureLogs } from './microservices-helpers';

export const REDIS_URL = process.env.TEST_REDIS_URL;
export const NATS_URL = process.env.TEST_NATS_URL;
export const RMQ_URL = process.env.TEST_RMQ_URL;
export const MQTT_URL = process.env.TEST_MQTT_URL;

export const opened: Array<{ close(): Promise<void> }> = [];

/** Closes what the test opened: each suite registers it, `afterEach(closeOpened)`. */
export async function closeOpened(): Promise<void> {
  for (const item of opened.splice(0).reverse()) await item.close().catch(() => {});
}

export const ns = `codec${crypto.randomUUID().slice(0, 8)}`;
export const P = (name: string) => `${ns}.${name}`;
export const events: unknown[] = [];
/** Items the `count` stream has produced. */
export const counts = { produced: 0 };

/** JSON behind a `~`: a peer reading plain JSON can't parse it. */
export const tilde: TextCodec = {
  name: 'tilde',
  contentType: 'application/x-tilde',
  binary: false,
  encode: (value) => `~${JSON.stringify(value)}`,
  decode: (data) => {
    if (!data.startsWith('~')) throw new Error('not tilde');

    return JSON.parse(data.slice(1));
  },
};

/** One buffer `tagged` encodes into, again and again, between bytes that aren't the message. */
let scratch = new Uint8Array(64);

/**
 * JSON behind a 0xB1 byte, returned as a view into the middle of a buffer it reuses: a
 * transport must respect the view's offset and length, and copy what it keeps.
 */
export const tagged: BinaryCodec = {
  name: 'tagged',
  contentType: 'application/x-tagged',
  binary: true,
  encode: (value) => {
    const json = new TextEncoder().encode(JSON.stringify(value));

    if (scratch.length < json.length + 10) scratch = new Uint8Array(json.length * 2 + 10);

    scratch.fill(0xaa);
    scratch[4] = 0xb1;
    scratch.set(json, 5);

    return scratch.subarray(4, 5 + json.length);
  },
  decode: (data) => {
    if (data[0] !== 0xb1) throw new Error('not tagged');

    return JSON.parse(new TextDecoder().decode(data.subarray(1)));
  },
};

@Controller()
class Codecs {
  @MessagePattern(P('echo'))
  echo(data: unknown) {
    return { echoed: data };
  }
  @MessagePattern(P('count'))
  async *count(n: number) {
    for (let i = 0; i < n; i++) {
      counts.produced++;
      yield i;
    }
  }
  /** The marker the request came with (NATS and RabbitMQ), null where it had none. */
  @MessagePattern(P('marker'))
  marker(_: unknown, ctx: unknown) {
    if (ctx instanceof NatsContext) {
      const headers = ctx.getHeaders();
      const get = (key: string) => (headers?.has(key) ? headers.get(key) : null);

      return { wire: get('bv-wire'), type: get('content-type') };
    }

    if (ctx instanceof RmqContext) {
      const { headers, contentType } = ctx.getMessage().properties;

      return { wire: headers?.['bv-wire'] ?? null, type: contentType ?? null };
    }

    return null;
  }
  @MessagePattern(P('poison'))
  poison() {
    return { poison: true };
  }
  @EventPattern(P('seen'))
  seen(data: unknown) {
    events.push(data);
  }
}

@Module({ controllers: [Codecs] })
export class CodecModule {}

export type Name = 'TCP' | 'REDIS' | 'NATS' | 'RMQ' | 'MQTT';

/** The transport options of a server and its clients (TCP: the server's port). */
export function transportOptions(name: Name, port: number): Record<string, unknown> {
  if (name === 'TCP') return { host: '127.0.0.1', port };

  if (name === 'REDIS') return { url: REDIS_URL };

  if (name === 'NATS') return { servers: NATS_URL };

  if (name === 'MQTT') return { url: MQTT_URL };

  return { urls: [RMQ_URL], queue: ns, queueOptions: { autoDelete: true } };
}

export async function start(name: Name, wire: Partial<MicroserviceOptions>) {
  const app = await Bunavel.createMicroservice(CodecModule, {
    transport: name,
    options: transportOptions(name, 0),
    ...wire,
  } as MicroserviceOptions);
  const logs = captureLogs();

  app.logger = logs.logger;
  opened.push(app);
  await app.listen();

  return Object.assign(app, { logs });
}

export const transports: Array<{ name: Name; codec: Codec; enabled: boolean }> = [
  { name: 'TCP', codec: tilde, enabled: true },
  { name: 'REDIS', codec: tilde, enabled: Boolean(REDIS_URL) },
  { name: 'NATS', codec: tagged, enabled: Boolean(NATS_URL) },
  { name: 'RMQ', codec: tagged, enabled: Boolean(RMQ_URL) },
  { name: 'MQTT', codec: tagged, enabled: Boolean(MQTT_URL) },
];
