import '../polyfills/symbol-metadata';

export function readMeta<T>(target: Function, key: symbol): T | undefined {
  const meta = target[Symbol.metadata];

  return meta ? (meta[key] as T | undefined) : undefined;
}
