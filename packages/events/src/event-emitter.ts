import { BEFORE_EMIT, consoleLogger, MAX_CACHED, NONE } from './events.constants';
import type {
  EmitArgs,
  EventListener,
  EventName,
  EventPayload,
  Fn,
  Key,
  NamesOf,
  Unsubscribe,
} from './events.types';
import type { EventEmitterOptions } from './interfaces/event-emitter-options.interface';
import type { EventsLogger } from './interfaces/events-logger.interface';
import type { Entry, Registration } from './interfaces/listener-entry.interface';
import type { ListenerOptions } from './interfaces/listener-options.interface';
import { insert } from './utils/insert.util';
import { isThenable } from './utils/is-thenable.util';
import { matches } from './utils/matches.util';
import { normalize } from './utils/normalize.util';

/**
 * In-process event bus. Listener lists are copy-on-write, so `emit()` iterates
 * without copying, and an exact name is one Map lookup. With wildcard listeners,
 * each emitted name's matching list is computed once and cached until the
 * listeners change.
 */
export class EventEmitter {
  logger: EventsLogger;
  shutdownTimeout: number;
  readonly wildcard: boolean;
  readonly delimiter: string;

  /** @internal */
  [BEFORE_EMIT]: (() => void) | undefined = undefined;

  private readonly exact = new Map<Key, readonly Entry[]>();
  private patterns: readonly Entry[] = NONE;
  private readonly cache = new Map<string, readonly Entry[]>();
  private readonly pending = new Set<Promise<unknown>>();
  private head = 0;
  private tail = 0;
  private closed = false;

  constructor(options: EventEmitterOptions = {}) {
    this.wildcard = options.wildcard ?? true;
    this.delimiter = options.delimiter ?? '.';
    if (this.delimiter === '') throw new TypeError('EventEmitter: delimiter must not be empty');
    this.logger = options.logger ?? consoleLogger;
    const timeout = options.shutdownTimeout ?? 10_000;
    if (typeof timeout !== 'number' || !(timeout >= 0) || !Number.isFinite(timeout))
      throw new TypeError(
        `EventEmitter: shutdownTimeout must be a finite number >= 0, got ${String(timeout)}`,
      );
    this.shutdownTimeout = timeout;
  }

  /**
   * Call every listener for `event` synchronously, in order (`async` ones after the
   * current task). Returns whether any listener was called (or scheduled). Never
   * throws because of a listener: errors and rejections are logged.
   */
  emit<const K extends EventName>(event: K, ...args: EmitArgs<K>): boolean;
  emit(event: Key, payload?: unknown): boolean {
    this[BEFORE_EMIT]?.();
    const list = this.match(event);
    let called = false;
    for (let i = 0; i < list.length; i++) {
      const e = list[i]!;
      if (!this.claim(e)) continue;
      called = true;
      if (e.async) {
        this.track(
          new Promise<void>((resolve) => setImmediate(resolve)).then(() => e.fn(payload, event)),
          e,
          event,
        );
        continue;
      }
      try {
        const result = e.fn(payload, event);
        if (isThenable(result)) this.track(Promise.resolve(result), e, event);
      } catch (error) {
        this.failed(e, event, error);
      }
    }
    return called;
  }

  /**
   * Call every listener and wait for all of them. Resolves to their results, in
   * listener order (`undefined` for a listener whose error was suppressed). If a
   * listener with `suppressErrors: false` fails, rejects with the first such error
   * once every listener has settled. Never throws synchronously.
   */
  emitAsync<const K extends EventName>(event: K, ...args: EmitArgs<K>): Promise<unknown[]>;
  emitAsync(event: Key, payload?: unknown): Promise<unknown[]> {
    try {
      this[BEFORE_EMIT]?.();
    } catch (error) {
      return Promise.reject(error);
    }
    const list = this.match(event);
    if (list.length === 0) return Promise.resolve([]);
    const runs: Promise<unknown>[] = [];
    const called: Entry[] = [];
    for (let i = 0; i < list.length; i++) {
      const e = list[i]!;
      if (!this.claim(e)) continue;
      called.push(e);
      let run: Promise<unknown>;
      if (e.async) {
        run = new Promise<void>((resolve) => setImmediate(resolve)).then(() =>
          e.fn(payload, event),
        );
      } else {
        try {
          run = Promise.resolve(e.fn(payload, event));
        } catch (error) {
          run = Promise.reject(error);
        }
      }
      runs.push(this.watch(run));
    }
    return Promise.allSettled(runs).then((settled) => {
      let first: { error: unknown } | undefined;
      const values = settled.map((s, i) => {
        if (s.status === 'fulfilled') return s.value;
        const e = called[i]!;
        if (e.suppressErrors || first) this.failed(e, event, s.reason);
        else first = { error: s.reason };
        return undefined;
      });
      if (first) throw first.error;
      return values;
    });
  }

  /**
   * Listen for one or several names (or wildcard patterns). Returns a function
   * that removes the listener.
   */
  on<const E extends EventName | readonly EventName[]>(
    event: E,
    listener: EventListener<EventPayload<NamesOf<E>>>,
    options?: ListenerOptions,
  ): Unsubscribe;
  on(event: Key | readonly Key[], listener: Function, options: ListenerOptions = {}): Unsubscribe {
    return this.add(event, listener, options, false);
  }

  /** Like `on()`, removed after the first call (for any of its names). */
  once<const E extends EventName | readonly EventName[]>(
    event: E,
    listener: EventListener<EventPayload<NamesOf<E>>>,
    options?: ListenerOptions,
  ): Unsubscribe;
  once(
    event: Key | readonly Key[],
    listener: Function,
    options: ListenerOptions = {},
  ): Unsubscribe {
    return this.add(event, listener, options, true);
  }

  /** Remove `listener` from `event` (the name or pattern it was registered with). */
  off(event: EventName, listener: Function): boolean {
    let removed = false;
    for (const e of this.registered(event)) {
      if (e.reg.fn !== listener) continue;
      this.removeEntries([e]);
      removed = true;
    }
    return removed;
  }

  /** Remove every listener registered under `event`, or every listener. */
  removeAllListeners(event?: EventName): void {
    if (event === undefined) {
      this.exact.clear();
      this.patterns = NONE;
      this.cache.clear();
      return;
    }
    this.removeEntries(this.registered(event));
  }

  /** How many listeners an emit of `event` would call (wildcards included). */
  listenerCount(event: EventName): number {
    this[BEFORE_EMIT]?.();
    return this.match(event).length;
  }

  /** Names and patterns that have listeners. */
  eventNames(): Array<string | symbol> {
    const names = new Set<Key>(this.exact.keys());
    for (const e of this.patterns) names.add(e.event);
    return [...names];
  }

  /** Resolves when listeners still running (async ones, returned promises) settle. Never rejects. */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled(this.pending);
  }

  /** Let running listeners finish (up to `shutdownTimeout`) while connections are still open. */
  async beforeApplicationShutdown(): Promise<void> {
    if (this.pending.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      // setTimeout clamps delays above 2^31-1 ms to ~1 ms: treat those as "wait forever".
      if (this.shutdownTimeout <= 2 ** 31 - 1)
        timer = setTimeout(() => resolve('timeout'), this.shutdownTimeout);
    });
    const result = await Promise.race([this.idle().then(() => 'done' as const), timedOut]);
    clearTimeout(timer);
    if (result === 'timeout')
      this.logger.error(
        `shutdown timed out after ${this.shutdownTimeout}ms with ${this.pending.size} listener(s) still running ` +
          '(a listener that awaits app.close() waits for itself: call it without await)',
        undefined,
      );
  }

  /** Every listener is removed on shutdown, so nothing outlives the app. */
  onApplicationShutdown(): void {
    this.closed = true;
    this.removeAllListeners();
  }

  // ---- internals ----

  private add(
    event: Key | readonly Key[],
    listener: Function,
    options: ListenerOptions,
    once: boolean,
  ): Unsubscribe {
    if (typeof listener !== 'function')
      throw new TypeError('EventEmitter: listener must be a function');
    if (this.closed) throw new Error('EventEmitter: closed (the app has shut down)');
    const names = normalize(event);
    const reg: Registration = { fn: listener, once, consumed: false, entries: [] };
    const label = options.name ?? (listener.name || 'anonymous');
    const fn = listener as Fn;
    for (const name of names) {
      const order = options.prependListener ? --this.head : ++this.tail;
      const segments = this.patternOf(name);
      const entry: Entry = {
        event: name,
        fn,
        label,
        async: options.async ?? false,
        suppressErrors: options.suppressErrors ?? true,
        order,
        segments,
        reg,
      };
      reg.entries.push(entry);
      if (segments) this.patterns = insert(this.patterns, entry);
      else this.exact.set(name, insert(this.exact.get(name) ?? NONE, entry));
    }
    this.cache.clear();
    return () => this.removeEntries(reg.entries);
  }

  /** Entries registered under exactly this name or pattern. */
  private registered(event: Key): Entry[] {
    const exact = this.exact.get(event) ?? NONE;
    return [...exact, ...this.patterns.filter((e) => e.event === event)];
  }

  private removeEntries(entries: readonly Entry[]): void {
    let changed = false;
    for (const e of entries) {
      if (e.segments) {
        const next = this.patterns.filter((x) => x !== e);
        if (next.length !== this.patterns.length) {
          this.patterns = next.length ? next : NONE;
          changed = true;
        }
      } else {
        const list = this.exact.get(e.event);
        if (!list?.includes(e)) continue;
        const next = list.filter((x) => x !== e);
        if (next.length) this.exact.set(e.event, next);
        else this.exact.delete(e.event);
        changed = true;
      }
    }
    if (changed) this.cache.clear();
  }

  /**
   * A `once` listener is consumed by whichever emit reaches it first (a nested emit
   * included). Like `on()` listeners, one removed during an emit still runs in it.
   */
  private claim(e: Entry): boolean {
    if (!e.reg.once) return true;
    if (e.reg.consumed) return false;
    e.reg.consumed = true;
    this.removeEntries(e.reg.entries);
    return true;
  }

  private match(event: Key): readonly Entry[] {
    if (this.patterns.length === 0 || typeof event === 'symbol') {
      return this.exact.get(event) ?? NONE;
    }
    const hit = this.cache.get(event);
    if (hit) return hit;
    const names = event.split(this.delimiter);
    const wild = this.patterns.filter((e) => matches(e.segments!, names, 0, 0));
    const exact = this.exact.get(event) ?? NONE;
    const list = wild.length === 0 ? exact : [...exact, ...wild].sort((a, b) => a.order - b.order);
    if (this.cache.size >= MAX_CACHED) this.cache.clear();
    this.cache.set(event, list);
    return list;
  }

  private patternOf(name: Key): readonly string[] | undefined {
    if (!this.wildcard || typeof name !== 'string') return undefined;
    const segments = name.split(this.delimiter);
    return segments.some((s) => s === '*' || s === '**') ? segments : undefined;
  }

  /** For emit(): a running listener whose failure is logged. */
  private track(run: Promise<unknown>, e: Entry, event: Key): void {
    this.watch(run.catch((error: unknown) => this.failed(e, event, error)));
  }

  /** Keeps `run` in `pending` until it settles, for shutdown draining. */
  private watch<T>(run: Promise<T>): Promise<T> {
    this.pending.add(run);
    const done = () => this.pending.delete(run);
    run.then(done, done);
    return run;
  }

  private failed(e: Entry, event: Key, error: unknown): void {
    try {
      this.logger.error(`listener ${e.label} for "${String(event)}" failed`, error);
    } catch {
      // A broken logger must not break the emitter.
    }
  }
}
