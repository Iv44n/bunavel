import type { MessageClass } from '../cqrs.types';
import { ownMeta } from '../utils/own-meta.util';

/**
 * Records the message classes a handler class takes, under `key` of its own metadata.
 * Stacked decorators add up. Validates eagerly, so a mistake fails at import time.
 */
export function addHandledTypes(
  decorator: string,
  method: 'execute' | 'handle',
  types: readonly unknown[],
  target: Function,
  ctx: ClassDecoratorContext,
  key: symbol,
): void {
  if (types.length === 0) throw new TypeError(`@${decorator}() needs at least one class`);

  for (const type of types) {
    if (typeof type !== 'function')
      throw new TypeError(
        `@${decorator}() takes classes, got ${type === null ? 'null' : typeof type} on ${String(ctx.name)}`,
      );
  }

  if (typeof (target.prototype as Record<string, unknown> | undefined)?.[method] !== 'function')
    throw new TypeError(
      `@${decorator}() on ${String(ctx.name)}: the class needs ${method === 'execute' ? 'an' : 'a'} ${method}() method`,
    );

  const list = Object.hasOwn(ctx.metadata, key) ? (ctx.metadata[key] as MessageClass[]) : [];

  for (const type of types as MessageClass[]) if (!list.includes(type)) list.push(type);

  ctx.metadata[key] = list;
}

/** The message classes a class declared it handles under `key` (not inherited). */
export function getHandledTypes(target: Function, key: symbol): readonly MessageClass[] {
  return ownMeta<MessageClass[]>(target, key) ?? [];
}
