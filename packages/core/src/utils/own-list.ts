import '../polyfills/symbol-metadata';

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
