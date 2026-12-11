/**
 * Shared by the microservices edge-case suites (test/microservices-edge-*.test.ts): the same
 * module started over every transport, so one hostile case runs over TCP, in-process, Redis,
 * NATS and RabbitMQ and its caller-visible outcome can be compared. Redis, NATS and RabbitMQ
 * join the matrix when TEST_REDIS_URL, TEST_NATS_URL and TEST_RMQ_URL are set.
 */
import { Bunavel, type ModuleImport } from 'bunavel';
import {
  createClient,
  RpcException,
  Transport,
  type ClientProxy,
  type MicroserviceApplication,
} from 'bunavel/microservices';
import { captureLogs } from './microservices-helpers';

export const REDIS_URL = process.env.TEST_REDIS_URL;

if (process.env.TEST_REQUIRE_SERVICES && !REDIS_URL)
  throw new Error('TEST_REDIS_URL is required when TEST_REQUIRE_SERVICES is set');

export const NATS_URL = process.env.TEST_NATS_URL;
export const RMQ_URL = process.env.TEST_RMQ_URL;

export type TransportName = 'TCP' | 'IN_PROCESS' | 'REDIS' | 'NATS' | 'RMQ';

/** TCP, in-process, and Redis with TEST_REDIS_URL. */
export const CORE_TRANSPORTS: TransportName[] = REDIS_URL
  ? ['TCP', 'IN_PROCESS', 'REDIS']
  : ['TCP', 'IN_PROCESS'];

/** Every transport this run can exercise: the core ones, NATS and RabbitMQ when their URLs are set. */
export const TRANSPORTS: TransportName[] = [
  ...CORE_TRANSPORTS,
  ...(NATS_URL ? (['NATS'] as const) : []),
  ...(RMQ_URL ? (['RMQ'] as const) : []),
];

/** The broker transports: a request nobody serves times out instead of failing fast. */
export const isBroker = (name: TransportName): boolean => name === 'REDIS' || name === 'NATS';

/**
 * A per-run prefix for patterns: Redis channels are shared by everything on one server, so
 * parallel runs (and the other suites) must not hear each other.
 */
export const ns = `edge${crypto.randomUUID().slice(0, 8)}`;
export const p = (name: string): string => `${ns}.${name}`;

export interface Started {
  app: MicroserviceApplication;
  logs: ReturnType<typeof captureLogs>;
  /** A new client of this server, closed by closeEdge(). */
  client(timeout?: number): ClientProxy;
}

const opened: Array<{ close(): Promise<void> }> = [];

/** Track something to close in closeEdge() (latest first). */
export function track<T extends { close(): Promise<void> }>(item: T): T {
  opened.push(item);

  return item;
}

export interface Target {
  port?: number;
  bus?: string;
  queue?: string;
}

/** The options a server or a client of `name` uses to meet at `target`. */
export function clientOptions(name: TransportName, target: Target) {
  switch (name) {
    case 'TCP':
      return { transport: Transport.TCP, options: { host: '127.0.0.1', port: target.port } };
    case 'REDIS':
      return { transport: Transport.REDIS, options: { url: REDIS_URL } };
    case 'NATS':
      return { transport: Transport.NATS, options: { servers: NATS_URL } };
    case 'RMQ':
      return { transport: Transport.RMQ, options: { urls: [RMQ_URL!], queue: target.queue } };
    default:
      return { transport: Transport.IN_PROCESS, options: { name: target.bus } };
  }
}

/** A fresh meeting point: a bus, a queue (TCP's port comes from listen()). */
export function newTarget(): Target {
  const id = crypto.randomUUID().slice(0, 8);

  return { port: 0, bus: `edge-${id}`, queue: `bunavel-test-edge-${id}` };
}

/** Start `root` as a microservice over `name`, logs captured. */
export async function startOver(
  name: TransportName,
  root: ModuleImport,
  opts: {
    drainTimeout?: number;
    /** Other server options (`streamCreditTimeout`...). */
    server?: Record<string, unknown>;
    setup?: (app: MicroserviceApplication) => void;
  } = {},
): Promise<Started> {
  const target = newTarget();
  const app = await Bunavel.createMicroservice(root, {
    ...clientOptions(name, target),
    ...opts.server,
    drainTimeout: opts.drainTimeout,
  } as Parameters<typeof Bunavel.createMicroservice>[1]);
  const logs = captureLogs();

  app.logger = logs.logger;
  opts.setup?.(app);
  track(app);
  await app.listen();
  target.port = app.port;

  return {
    app,
    logs,
    client: (timeout) =>
      track(
        createClient({ ...clientOptions(name, target), timeout } as Parameters<
          typeof createClient
        >[0]),
      ),
  };
}

/** A TCP port nothing listens on (now). */
export function freePort(): number {
  const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
  const port = probe.port;

  probe.stop(true);

  return port;
}

/**
 * `count` results of `open`, started `batch` at a time: thousands of simultaneous connects
 * overflow the listen backlog (128 on macOS) and some are refused.
 */
export async function inBatches<T>(
  count: number,
  open: () => Promise<T>,
  batch = 100,
): Promise<T[]> {
  const out: T[] = [];

  for (let i = 0; i < count; i += batch)
    out.push(...(await Promise.all(Array.from({ length: Math.min(batch, count - i) }, open))));

  return out;
}

export async function closeEdge(): Promise<void> {
  for (const item of opened.splice(0).reverse()) await item.close().catch(() => {});
}

/**
 * What a caller sees, comparable across transports: the reply, or the error's class and
 * what the server sent (RpcException) or its message.
 */
export async function outcome(run: () => PromiseLike<unknown>): Promise<unknown> {
  try {
    return { ok: await run() };
  } catch (error) {
    if (error instanceof RpcException) return { rpc: error.getError() };

    if (error instanceof Error) return { error: error.name, message: error.message };

    return { thrown: String(error) };
  }
}

/** Every value of a streamed reply, then how it ended. */
export async function collect(stream: AsyncIterable<unknown>): Promise<unknown[]> {
  const out: unknown[] = [];

  try {
    for await (const value of stream) out.push(value);

    out.push('end');
  } catch (error) {
    out.push(
      error instanceof RpcException
        ? { rpc: error.getError() }
        : { error: (error as Error).name, message: (error as Error).message },
    );
  }

  return out;
}

/** A TCP frame: `<length>#<json>`, the length in UTF-16 code units. */
export function frame(value: unknown): string {
  const json = typeof value === 'string' ? value : JSON.stringify(value);

  return `${json.length}#${json}`;
}

/** Resolves when `fn` is true; fails after `ms`. Polls on timers, never racing real work. */
export async function waitFor(
  fn: () => boolean | Promise<boolean>,
  ms = 5000,
  what = 'condition',
  interval = 5,
): Promise<void> {
  const end = Date.now() + ms;

  while (!(await fn())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);

    await Bun.sleep(interval);
  }
}

/** A promise with its resolve function, to let a handler wait for the test. */
export function gate<T = void>(): { promise: Promise<T>; open: (value: T) => void } {
  let open!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (open = resolve));

  return { promise, open };
}
