import { MAX_CACHED, NONE } from './events.constants';
import type { Fn, Key } from './events.types';
import type { Entry, Registration } from './interfaces/listener-entry.interface';
import type { ListenerOptions } from './interfaces/listener-options.interface';
import { insert } from './utils/insert.util';
import { matches } from './utils/matches.util';

/**
 * @internal An EventEmitter's listeners. Lists are copy-on-write, so an emit iterates without
 * copying, and an exact name is one Map lookup. With wildcard listeners, each emitted name's
 * matching list is computed once and cached until the listeners change.
 */
export class ListenerTable {
  private readonly exact = new Map<Key, readonly Entry[]>();
  private patterns: readonly Entry[] = NONE;
  private readonly cache = new Map<string, readonly Entry[]>();
  private head = 0;
  private tail = 0;

  constructor(
    private readonly wildcard: boolean,
    private readonly delimiter: string,
  ) {}

  /** Adds `listener` under each name (or pattern). */
  register(
    names: readonly Key[],
    listener: Function,
    options: ListenerOptions,
    once: boolean,
  ): Registration {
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

    return reg;
  }

  /** Entries registered under exactly this name or pattern. */
  registered(event: Key): Entry[] {
    const exact = this.exact.get(event) ?? NONE;

    return [...exact, ...this.patterns.filter((e) => e.event === event)];
  }

  remove(entries: readonly Entry[]): void {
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

  clear(): void {
    this.exact.clear();
    this.patterns = NONE;
    this.cache.clear();
  }

  /** Names and patterns that have listeners. */
  names(): Array<string | symbol> {
    const names = new Set<Key>(this.exact.keys());

    for (const e of this.patterns) names.add(e.event);

    return [...names];
  }

  /**
   * A `once` listener is consumed by whichever emit reaches it first (a nested emit
   * included). Like `on()` listeners, one removed during an emit still runs in it.
   */
  claim(e: Entry): boolean {
    if (!e.reg.once) return true;

    if (e.reg.consumed) return false;

    e.reg.consumed = true;
    this.remove(e.reg.entries);

    return true;
  }

  match(event: Key): readonly Entry[] {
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
}
