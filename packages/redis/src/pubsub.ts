import type { RedisClient } from 'bun';
import { inject, ModuleRef, InjectionToken, type Token } from '@bunavel/core';
import { ownList, readMeta } from '@bunavel/core/internal';
import type { Redis } from './redis.module';

/** Called for every message on a subscribed channel. A returned promise is awaited for errors only. */
export type RedisMessageHandler = (message: string, channel: string) => unknown;
export type RedisJsonHandler<T> = (value: T, channel: string) => unknown;
/** Removes the handler; unsubscribes the channel on Redis when it was the last one. Idempotent. */
export type RedisUnsubscribe = () => Promise<void>;

export interface PubSubLogger {
  warn(message: string): void;
  error(message: string, error: unknown): void;
}

const consoleLogger: PubSubLogger = {
  warn: (m) => console.warn(`[bunavel:redis] ${m}`),
  error: (m, e) => console.error(`[bunavel:redis] ${m}`, e),
};

interface Entry {
  readonly handler: RedisMessageHandler;
}

type Listener = (message: string, channel: string) => void;

/**
 * Pub/sub for one Redis connection. `publish()` goes through the shared client;
 * subscriptions use a dedicated connection made with Bun's `duplicate()` on the
 * first `subscribe()`, because a client in subscriber mode can't run other
 * commands. That connection is closed on app shutdown.
 *
 * Bun reconnects a dropped connection but does not restore its subscriptions,
 * so they are re-sent on every reconnect. If Bun gives up (retries exhausted),
 * the connection is retried at once, then with backoff from `reconnectDelay`. Messages published while disconnected are lost: that is
 * Redis pub/sub's at-most-once delivery.
 */
export class RedisPubSub {
  logger: PubSubLogger = consoleLogger;
  /** After Bun gives up on the subscriber: first retry is immediate, then this many ms, doubling to 30s. */
  reconnectDelay = 1000;

  private readonly handlers = new Map<string, Set<Entry>>();
  /** Channels SUBSCRIBEd on the subscriber connection. */
  private readonly subscribed = new Set<string>();
  private subscriber: Promise<RedisClient> | undefined;
  private current: RedisClient | undefined;
  private ops: Promise<unknown> = Promise.resolve();
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnecting = false;
  /** Failed reconnects since the last successful one. */
  private attempts = 0;
  private lastWarning = -Infinity;
  private closed = false;
  /**
   * The current Bun listener per channel: the only one that delivers. Bun keeps listeners
   * across reconnects and can keep one from a subscribe() that failed; those are not current,
   * so they ignore messages and nothing is delivered twice.
   */
  private readonly listeners = new Map<string, Listener>();
  /** Every listener Bun may hold per channel (current or stale), so stale ones can be pruned. */
  private readonly registered = new Map<string, Set<Listener>>();
  /** Rejecters for subscription commands in flight; called when the connection closes. */
  private readonly inflight = new Set<(error: Error) => void>();

  /**
   * @param createSubscriber Returns a new, unconnected client for subscriptions. Default:
   *   `client.duplicate()`. RedisModule passes one without `idleTimeout` when the base
   *   connection sets it, since a quiet channel would otherwise be dropped over and over.
   */
  constructor(
    readonly name: string,
    private readonly client: Redis,
    private readonly createSubscriber?: () => RedisClient,
  ) {}

  /** Whether the subscriber connection exists and is connected. */
  get connected(): boolean {
    return this.current?.connected ?? false;
  }

  /** Channels with at least one handler. */
  get channels(): string[] {
    return [...this.handlers.keys()];
  }

  /** Publish on the shared client. Resolves to the number of subscribers that received it. */
  publish(channel: string, message: string): Promise<number> {
    return this.client.publish(channel, message);
  }

  /** `publish(channel, JSON.stringify(value))`. */
  publishJson(channel: string, value: unknown): Promise<number> {
    const json = JSON.stringify(value);
    if (json === undefined)
      return Promise.reject(new TypeError(`RedisPubSub.publishJson(${channel}): not JSON`));
    return this.publish(channel, json);
  }

  /**
   * Call `handler` for each message on `channel` (or each of several). Resolves
   * once Redis confirms the subscription, to a function that removes it. A
   * handler that throws or rejects is logged; other handlers and the connection
   * are unaffected.
   */
  async subscribe(
    channel: string | readonly string[],
    handler: RedisMessageHandler,
  ): Promise<RedisUnsubscribe> {
    const channels = normalize(channel);
    if (typeof handler !== 'function')
      throw new TypeError('RedisPubSub.subscribe: handler must be a function');
    if (this.closed) throw new Error('RedisPubSub: closed');
    // A fresh entry per call: the same function subscribed twice runs twice and unsubscribes separately.
    const entry: Entry = { handler };
    for (const c of channels) {
      let set = this.handlers.get(c);
      if (!set) this.handlers.set(c, (set = new Set()));
      set.add(entry);
    }
    try {
      await this.serial(() => this.sync(channels));
      // close() landed while this was queued.
      if (this.closed) throw new Error('RedisPubSub: closed');
    } catch (error) {
      this.remove(channels, entry);
      // A multi-channel subscribe can fail part-way (e.g. NOPERM on one channel): undo the
      // channels that did subscribe and now have no handlers.
      this.resync(channels);
      throw this.closed ? new Error('RedisPubSub: closed', { cause: error }) : error;
    }
    let done = false;
    return async () => {
      if (done || this.closed) return;
      done = true;
      this.remove(channels, entry);
      try {
        await this.serial(() => this.sync(channels));
      } catch (error) {
        // Part-way failure: retry the rest once, in the background.
        this.resync(channels);
        throw error;
      }
    };
  }

  /** Like `subscribe()`, with each message parsed as JSON. Invalid JSON is logged and skipped. */
  subscribeJson<T = unknown>(
    channel: string | readonly string[],
    handler: RedisJsonHandler<T>,
  ): Promise<RedisUnsubscribe> {
    return this.subscribe(channel, (message, from) => {
      let value: T;
      try {
        value = JSON.parse(message) as T;
      } catch (error) {
        this.logger.error(`invalid JSON on "${from}"`, error);
        return;
      }
      return handler(value, from);
    });
  }

  /** Close the subscriber connection and drop every handler. Later `subscribe()` calls reject. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    this.failInflight(new Error('RedisPubSub: closed'));
    this.reconnectTimer = undefined;
    this.handlers.clear();
    this.subscribed.clear();
    const pending = this.subscriber;
    const sub = this.current;
    this.subscriber = undefined;
    this.current = undefined;
    if (sub) {
      // Closed at once, even mid-connect, so shutdown never waits on connectionTimeout.
      sub.onconnect = null;
      sub.onclose = null;
      sub.close();
    }
    // An open() still inside duplicate() sees `closed` when it returns and closes that client;
    // waiting for it here could take connectionTimeout.
    pending?.catch(() => {});
  }

  onApplicationShutdown(): Promise<void> {
    return this.close();
  }

  /**
   * Subscribe on Bun with a fresh listener that becomes the current one for `channels`.
   * One channel per command: in Bun 1.4.5 a multi-channel UNSUBSCRIBE resolves on its first
   * reply and the rest resolve later commands, and a multi-channel SUBSCRIBE after leaving
   * subscriber mode can register nothing. Single-channel commands behave.
   */
  private async listen(sub: RedisClient, channels: string[]): Promise<void> {
    const listener: Listener = (message, channel) => {
      if (this.listeners.get(channel) === listener) this.dispatch(message, channel);
    };
    for (const c of channels) {
      let set = this.registered.get(c);
      if (!set) this.registered.set(c, (set = new Set()));
      set.add(listener);
      await this.untilClosed(sub.subscribe(c, listener));
      // Switch only once it is registered: until then the previous listener keeps delivering.
      this.listeners.set(c, listener);
      this.subscribed.add(c);
    }
    await this.prune(sub, channels);
  }

  /**
   * Best effort: remove listeners Bun holds for `channels` that are no longer current.
   * Removing one that isn't the channel's last is local; removing the last also unsubscribes
   * the channel, which only happens for channels without handlers. Stops at the first error
   * (e.g. ERR_REDIS_INVALID_STATE once the client has left subscriber mode).
   */
  private async prune(sub: RedisClient, channels: Iterable<string>): Promise<void> {
    for (const c of channels) {
      const set = this.registered.get(c);
      if (!set) continue;
      const current = this.listeners.get(c);
      for (const l of set) {
        if (l === current) continue;
        try {
          await this.untilClosed(sub.unsubscribe(c, l));
        } catch {
          return;
        }
        set.delete(l);
      }
      if (set.size === 0) this.registered.delete(c);
    }
  }

  /** Fans a message out to the channel's handlers. */
  private dispatch(message: string, channel: string): void {
    const set = this.handlers.get(channel);
    if (!set) return;
    // Snapshot: a handler subscribed while this message is dispatched starts with the next one.
    for (const { handler } of Array.from(set)) {
      try {
        const result = handler(message, channel);
        if (isThenable(result))
          Promise.resolve(result).catch((error: unknown) => this.handlerFailed(channel, error));
      } catch (error) {
        this.handlerFailed(channel, error);
      }
    }
  }

  private handlerFailed(channel: string, error: unknown): void {
    this.logger.error(`handler for "${channel}" failed`, error);
  }

  private remove(channels: string[], entry: Entry): void {
    for (const c of channels) {
      const set = this.handlers.get(c);
      if (set?.delete(entry) && set.size === 0) this.handlers.delete(c);
    }
  }

  /**
   * Settle a subscription command when the connection closes. A server error in subscriber
   * mode (e.g. NOPERM for a channel) makes Bun close the connection without ever settling
   * that command's promise, which would stall every later change.
   */
  private untilClosed<T>(command: Promise<T>): Promise<T> {
    let fail!: (error: Error) => void;
    const closed = new Promise<never>((_, reject) => (fail = reject));
    this.inflight.add(fail);
    return Promise.race([command, closed]).finally(() => this.inflight.delete(fail));
  }

  private failInflight(error: Error): void {
    for (const fail of this.inflight) fail(error);
    this.inflight.clear();
  }

  /** Best-effort, queued sync after a failure; errors are dropped. */
  private resync(channels: string[]): void {
    if (this.closed) return;
    this.serial(() => this.sync(channels)).catch(() => {});
  }

  /** Run subscription changes one at a time, so a fast subscribe/unsubscribe can't reorder. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.ops.then(fn, fn);
    this.ops = run.catch(() => {});
    return run;
  }

  /** Bring Redis in line with `handlers` for these channels. */
  private async sync(channels: string[]): Promise<void> {
    if (this.closed) return;
    const add = channels.filter((c) => this.handlers.has(c) && !this.subscribed.has(c));
    const drop = channels.filter((c) => !this.handlers.has(c) && this.subscribed.has(c));
    if (add.length > 0) {
      const sub = await this.connection();
      await this.listen(sub, add);
    }
    for (const c of drop) {
      const sub = this.current;
      try {
        if (sub?.connected) {
          await this.untilClosed(sub.unsubscribe(c));
          this.registered.delete(c);
        }
      } catch (error) {
        if (sub?.connected) throw error;
      }
      // While disconnected, forgetting the channel is enough: the server lost it already,
      // resubscribe() only restores channels that still have handlers, and it prunes the
      // listener Bun still holds.
      this.subscribed.delete(c);
      this.listeners.delete(c);
    }
  }

  private connection(): Promise<RedisClient> {
    if (!this.subscriber) {
      const opening = this.open();
      this.subscriber = opening;
      // A failed open is not cached, so the next subscribe() tries again.
      opening.catch(() => {
        if (this.subscriber === opening) this.subscriber = undefined;
      });
    }
    return this.subscriber;
  }

  private async open(): Promise<RedisClient> {
    const sub = this.createSubscriber ? this.createSubscriber() : await this.client.duplicate();
    if (this.closed) {
      sub.close();
      throw new Error('RedisPubSub: closed');
    }
    // Kept before connecting, so close() can abort a connect that hangs.
    this.current = sub;
    // A client that isn't connected (a new one, or duplicate() of a client that isn't
    // connected) is connected now, so onconnect means "reconnected".
    if (!sub.connected) {
      try {
        await sub.connect();
      } catch (error) {
        if (this.current === sub) this.current = undefined;
        sub.close();
        throw this.closed ? new Error('RedisPubSub: closed') : error;
      }
    }
    if (this.closed) {
      sub.close();
      throw new Error('RedisPubSub: closed');
    }
    sub.onconnect = () => this.resubscribe(sub);
    sub.onclose = (error) => {
      this.failInflight(error ?? new Error('Connection closed'));
      this.lost(sub, error);
    };
    return sub;
  }

  /**
   * Bun keeps its listeners across a reconnect but the server has forgotten the
   * subscriptions. Subscribe the channels that still have handlers again, with a new
   * listener that replaces the old one once registered (see `listeners`), then prune.
   */
  private resubscribe(sub: RedisClient): void {
    this.attempts = 0;
    if (this.closed) return;
    this.serial(async () => {
      if (this.closed) return;
      this.subscribed.clear();
      // From handlers, not `subscribed`: if this fails, the next onconnect still knows the set.
      const live = [...this.handlers.keys()];
      if (live.length > 0) await this.listen(sub, live);
      await this.prune(
        sub,
        [...this.registered.keys()].filter((c) => !this.handlers.has(c)),
      );
    }).catch((error: unknown) => this.logger.error('re-subscribing after reconnect failed', error));
  }

  /**
   * onclose: Bun stopped reconnecting. Retry at once, then back off
   * (`reconnectDelay`, doubling, capped at 30s). Warns at most every 30s.
   */
  private lost(sub: RedisClient, error: Error | undefined): void {
    if (this.closed || this.reconnectTimer || this.reconnecting) return;
    const delay =
      this.attempts === 0
        ? 0
        : Math.min(this.reconnectDelay * 2 ** (this.attempts - 1), MAX_RECONNECT_DELAY);
    this.attempts++;
    const now = Date.now();
    if (now - this.lastWarning >= WARN_INTERVAL) {
      this.lastWarning = now;
      this.logger.warn(
        `subscriber connection (${this.name}) closed: ${error?.message ?? 'unknown error'}; reconnecting`,
      );
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.closed) return;
      this.reconnecting = true;
      // onconnect re-subscribes; a failure schedules the next, later try.
      sub.connect().then(
        () => {
          this.reconnecting = false;
        },
        (e: unknown) => {
          this.reconnecting = false;
          this.lost(sub, e instanceof Error ? e : new Error(String(e)));
        },
      );
    }, delay);
  }
}

const MAX_RECONNECT_DELAY = 30_000;
const WARN_INTERVAL = 30_000;

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function normalize(channel: string | readonly string[]): string[] {
  const list = typeof channel === 'string' ? [channel] : [...channel];
  if (list.length === 0) throw new TypeError('RedisPubSub: at least one channel is required');
  for (const c of list) {
    if (typeof c !== 'string' || c === '')
      throw new TypeError(`RedisPubSub: channel must be a non-empty string, got ${String(c)}`);
  }
  return [...new Set(list)];
}

// ---- tokens ----

const pubsubTokens = new Map<string, InjectionToken<RedisPubSub>>();
/** `RedisPubSub` itself for the default connection; a named token otherwise. */
export function pubsubTokenFor(name: string | undefined): Token<RedisPubSub> {
  if (!name) return RedisPubSub;
  let t = pubsubTokens.get(name);
  if (!t) pubsubTokens.set(name, (t = new InjectionToken<RedisPubSub>(`RedisPubSub(${name})`)));
  return t;
}

// ---- @OnRedisMessage ----

const LISTENERS = Symbol.for('bunavel:redis-listeners');

export interface OnRedisMessageOptions {
  /** Named connection (`RedisModule.forRoot({ name })`). Default: the default connection. */
  connection?: string;
  /** Parse each message as JSON before calling the method. */
  json?: boolean;
}

interface ListenerDef {
  key: string | symbol;
  channels: string[];
  options: OnRedisMessageOptions;
}

// Method syntax makes the parameter bivariant, so a `{ json: true }` method can type its value.
interface MessageMethodShape<This> {
  method(this: This, message: unknown, channel: string): unknown;
}
type MessageMethod<This> = MessageMethodShape<This>['method'];

/**
 * Subscribe a provider or controller method to one or more channels. Discovered
 * at bootstrap (`app.listen()` / `app.init()`), unsubscribed on shutdown. The
 * method gets `(message, channel)`; with `{ json: true }`, the parsed value.
 */
export function OnRedisMessage(
  channel: string | readonly string[],
  options: OnRedisMessageOptions = {},
) {
  const channels = normalize(channel);
  return <This>(
    _value: MessageMethod<This>,
    ctx: ClassMethodDecoratorContext<This, MessageMethod<This>>,
  ) => {
    ownList<ListenerDef>(ctx.metadata, LISTENERS).push({ key: ctx.name, channels, options });
  };
}

function getListeners(target: Function): ListenerDef[] {
  return readMeta<ListenerDef[]>(target, LISTENERS) ?? [];
}

// Every RedisModule registration adds an explorer; only the first per app does the work.
const explored = new WeakSet<object>();

/** Finds @OnRedisMessage methods on every provider and controller and subscribes them. */
export class RedisPubSubExplorer {
  private readonly moduleRef = inject(ModuleRef);

  async onApplicationBootstrap(): Promise<void> {
    const container = this.moduleRef.container;
    if (explored.has(container)) return;
    const seen = new Set<object>();
    const plan: Array<{ pubsub: RedisPubSub; def: ListenerDef; fn: RedisMessageHandler }> = [];
    // Resolve every connection first, so a bad name fails boot before anything subscribes.
    for (const mod of container.modules) {
      // A listener needs one long-lived instance: fail boot rather than silently never subscribe.
      for (const { cls, reason } of mod.nonSingletons()) {
        const def = getListeners(cls)[0];
        if (def) {
          throw new Error(
            `@OnRedisMessage on ${cls.name}.${String(def.key)}, but ${cls.name} is ${reason}. ` +
              'Message listeners need a singleton: move the listener to a class without request-scoped dependencies',
          );
        }
      }
      for (const instance of mod.instances()) {
        if (typeof instance !== 'object' || instance === null || seen.has(instance)) continue;
        seen.add(instance);
        const ctor: unknown = instance.constructor;
        // A useValue object may have no constructor (Object.create(null)).
        if (typeof ctor !== 'function') continue;
        for (const def of getListeners(ctor)) {
          const method = (instance as Record<string | symbol, unknown>)[def.key];
          if (typeof method !== 'function') continue;
          const name = def.options.connection;
          const pubsub = this.moduleRef.get(pubsubTokenFor(name), { optional: true });
          if (!pubsub)
            throw new Error(
              `@OnRedisMessage on ${ctor.name}.${String(def.key)}: ` +
                (name
                  ? `no Redis connection named "${name}". Register it with RedisModule.forRoot({ name }).`
                  : 'no default Redis connection. Register it with RedisModule.forRoot().'),
            );
          const fn = (value: unknown, channel: string): unknown =>
            Reflect.apply(method, instance, [value, channel]);
          plan.push({ pubsub, def, fn });
        }
      }
    }
    const results = await Promise.allSettled(
      plan.map(({ pubsub, def, fn }) =>
        def.options.json
          ? pubsub.subscribeJson(def.channels, fn)
          : pubsub.subscribe(def.channels, fn),
      ),
    );
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) {
      // Undo the ones that worked, so a retried init() starts clean.
      await Promise.allSettled(
        results.flatMap((r) => (r.status === 'fulfilled' ? [r.value()] : [])),
      );
      throw failed.reason;
    }
    // Only after success, so a retried init() after a failure subscribes again.
    explored.add(container);
  }
}
