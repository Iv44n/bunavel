import '@bunavel/core/internal';

/**
 * Metadata a class declared itself, not inherited: a subclass of a handler is not a
 * handler unless it is decorated too (else both would handle the same messages).
 */
export function ownMeta<T>(target: Function, key: symbol): T | undefined {
  // An undecorated subclass has no metadata of its own: it reads its parent's statically.
  if (!Object.hasOwn(target, Symbol.metadata)) return undefined;

  const meta = target[Symbol.metadata];

  return meta && Object.hasOwn(meta, key) ? (meta[key] as T) : undefined;
}
