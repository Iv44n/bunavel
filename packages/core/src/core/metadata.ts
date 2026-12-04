// Bun implements TC39 decorators but does not define Symbol.metadata, so
// `ctx.metadata` is never attached to the class. Polyfilling the symbol makes
// Bun's decorator runtime attach it (with prototype-chain inheritance).
(Symbol as { metadata?: symbol }).metadata ??= Symbol.for('Symbol.metadata');

/**
 * Returns a list stored under `key` that is OWNED by this class's metadata.
 *
 * Subclass metadata inherits from the parent's through the prototype chain, so
 * a naive `meta[key] ??= []` in a subclass would push into the parent's array.
 * We copy the inherited list on first write instead.
 */
export function ownList<T>(meta: DecoratorMetadataObject, key: symbol): T[] {
  if (!Object.hasOwn(meta, key)) {
    const inherited = meta[key] as T[] | undefined;
    meta[key] = inherited ? [...inherited] : [];
  }
  return meta[key] as T[];
}

export function readMeta<T>(target: Function, key: symbol): T | undefined {
  const meta = target[Symbol.metadata];
  return meta ? (meta[key] as T | undefined) : undefined;
}
