import { RedisClient, type RedisOptions as BunRedisOptions } from 'bun';
import {
  type Attributes,
  type CallEnd,
  type Instrumentation,
  instrumentationHere,
  observeLeaf,
} from '@bunavel/core/internal';
import { RedisNamespace } from './utils/redis-namespace';
import { redisSpanAttributes } from './utils/redis-span-attributes';

type AnyFn = (...args: unknown[]) => unknown;

/** Methods that send no command of their own, or enter subscriber mode: not traced. */
const UNTRACED = new Set([
  'constructor',
  'connect',
  'close',
  'duplicate',
  'subscribe',
  'unsubscribe',
  'psubscribe',
  'punsubscribe',
]);

/** Methods named other than the command they send. */
const COMMANDS: Record<string, string> = { getBuffer: 'GET' };

interface Traced {
  source: () => Instrumentation | undefined;
  attributes: Attributes;
  /** The connection's `db.namespace`, followed through SELECT, MULTI and EXEC. */
  namespace: RedisNamespace;
  /** The app's own `onconnect` and `onclose` handlers. */
  handlers: Partial<Record<Hook, Handler | null>>;
}

type Hook = 'onconnect' | 'onclose';
type Handler = (this: RedisClient, ...args: unknown[]) => void;

/** Bun's `onconnect` and `onclose` accessors, which the subclass wraps. */
const bunHooks: Record<Hook, PropertyDescriptor | undefined> = {
  onconnect: Object.getOwnPropertyDescriptor(RedisClient.prototype, 'onconnect'),
  onclose: Object.getOwnPropertyDescriptor(RedisClient.prototype, 'onclose'),
};

const tracing = new WeakMap<object, Traced>();

/** A failed command's end: the Redis error prefix (`WRONGTYPE`, `ERR`) as its status code. */
function errorEnd(error: unknown): CallEnd {
  const e = error as { code?: unknown; message?: unknown } | null;
  const prefix =
    e?.code === 'ERR_REDIS_SERVER_ERROR' && typeof e.message === 'string'
      ? /^[A-Z]+(?=\s|$)/.exec(e.message)?.[0]
      : undefined;

  return prefix ? { error, attributes: { 'db.response.status_code': prefix } } : { error };
}

/**
 * Bun's RedisClient whose commands are observed `redis` calls: a CLIENT span per command
 * under a TelemetryModule tracer (`db.system.name: redis`, `db.operation.name: GET`,
 * `db.namespace`, `server.address`, `server.port`), never its arguments; one check per
 * command without one. Subscriptions and `duplicate()`'s connections are not traced.
 * RedisModule's connections are built with it.
 */
export class TracedRedisClient extends RedisClient {
  constructor(
    url?: string,
    options?: BunRedisOptions,
    source: () => Instrumentation | undefined = instrumentationHere(),
  ) {
    super(url, options);

    const attributes = redisSpanAttributes(url);
    const t: Traced = {
      source,
      attributes,
      namespace: new RedisNamespace(attributes),
      handlers: {},
    };

    tracing.set(this, t);

    // A dropped connection loses its SELECT and its transaction, and a new one (a reconnect
    // too) is on the URL's database: Bun doesn't select another again. `db.namespace` follows,
    // around the app's own handlers.
    for (const hook of ['onconnect', 'onclose'] as const)
      bunHooks[hook]?.set?.call(this, function (this: RedisClient, ...args: unknown[]) {
        t.namespace.reset();
        t.handlers[hook]?.apply(this, args);
      });
  }
}

function traced(name: string, base: AnyFn): AnyFn {
  const fixed = COMMANDS[name] ?? name.toUpperCase();

  return function (this: RedisClient, ...args: unknown[]): unknown {
    const t = tracing.get(this);

    if (!t) return base.apply(this, args);

    const send = name === 'send';
    const command = send ? String(args[0]).toUpperCase() : fixed;
    const out = observeLeaf(
      t.source(),
      'redis',
      () => ({
        kind: 'client',
        op: 'redis',
        name: command,
        attributes: { ...t.attributes, 'db.operation.name': command },
      }),
      () => base.apply(this, args),
      errorEnd,
    );
    // SELECT's database: `select(3)`, `send('SELECT', ['3'])`.
    const index = send ? (args[1] as unknown[] | undefined)?.[0] : args[0];

    return t.namespace.track(command, index, out);
  };
}

// The app's connect and close handlers, kept beside the client's own (which reset
// `db.namespace` around them). Accessors on the subclass's prototype: Bun's typings declare
// properties.
for (const hook of ['onconnect', 'onclose'] as const)
  Object.defineProperty(TracedRedisClient.prototype, hook, {
    configurable: true,
    get(this: RedisClient) {
      return tracing.get(this)?.handlers[hook] ?? null;
    },
    set(this: RedisClient, handler: Handler | null) {
      const t = tracing.get(this);

      if (t) t.handlers[hook] = handler;
      else bunHooks[hook]?.set?.call(this, handler);
    },
  });

// Every command method of Bun's client, wrapped on this subclass's own prototype (Bun's
// class is left as it is). A getter (`connected`) is not a command.
for (const name of Object.getOwnPropertyNames(RedisClient.prototype)) {
  const descriptor = Object.getOwnPropertyDescriptor(RedisClient.prototype, name);

  if (UNTRACED.has(name) || typeof descriptor?.value !== 'function') continue;

  Object.defineProperty(TracedRedisClient.prototype, name, {
    configurable: true,
    writable: true,
    value: traced(name, descriptor.value as AnyFn),
  });
}
