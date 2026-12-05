import { ownList, readMeta } from '@bunavel/core/internal';
import type { EventListener, EventName, EventPayload, NamesOf } from './types';

const LISTENERS = Symbol.for('bunavel:event-listeners');

export interface OnEventOptions {
  /** Run after the current task (`setImmediate`), so `emit()` returns first. */
  async?: boolean;
  /** Put this listener before the ones already registered. */
  prependListener?: boolean;
  /**
   * Default `true`: an error is logged with the event and `Class.method`. With
   * `false`, `emitAsync()` rejects with it. `emit()` always logs and never throws.
   */
  suppressErrors?: boolean;
}

export interface ListenerDef {
  key: string | symbol;
  events: Array<string | symbol>;
  options: OnEventOptions;
  /** Metadata object of the class that declared it. */
  owner: object;
}

/**
 * Listen for an event (or several, or a wildcard pattern) on a singleton provider or
 * controller method. Registered after every provider is built, before any
 * `onApplicationBootstrap` hook runs; removed on shutdown. The method gets
 * `(payload, eventName)`; a registered event name checks the payload type.
 */
export function OnEvent<const E extends EventName | readonly EventName[]>(
  event: E,
  options: OnEventOptions = {},
) {
  const names = event as string | symbol | readonly (string | symbol)[];
  const list = typeof names === 'string' || typeof names === 'symbol' ? [names] : [...names];
  if (list.length === 0) throw new TypeError('@OnEvent: at least one event name is required');
  for (const e of list) {
    if (typeof e !== 'symbol' && (typeof e !== 'string' || e === ''))
      throw new TypeError(
        `@OnEvent: event name must be a non-empty string or a symbol, got ${String(e)}`,
      );
  }
  return <This>(
    _value: EventListener<EventPayload<NamesOf<E>>, This>,
    ctx: ClassMethodDecoratorContext<This, EventListener<EventPayload<NamesOf<E>>, This>>,
  ) => {
    // Discovery calls instance methods by name, so these would be silently skipped.
    if (ctx.static || ctx.private)
      throw new TypeError(
        `@OnEvent can't be used on ${ctx.static ? 'static' : 'private'} method ${String(ctx.name)}: ` +
          'listeners are public instance methods',
      );
    const defs = ownList<ListenerDef>(ctx.metadata, LISTENERS);
    // An override that is decorated again replaces the parent's listeners for that method
    // (the method is looked up on the instance, so keeping both would call it twice).
    for (let i = defs.length - 1; i >= 0; i--) {
      const d = defs[i]!;
      if (d.key === ctx.name && d.owner !== ctx.metadata) defs.splice(i, 1);
    }
    defs.push({ key: ctx.name, events: list, options, owner: ctx.metadata });
  };
}

export function getEventListeners(target: Function): ListenerDef[] {
  return readMeta<ListenerDef[]>(target, LISTENERS) ?? [];
}
