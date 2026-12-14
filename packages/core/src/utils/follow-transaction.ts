/**
 * How a `followTransaction()` stand-in finds the transaction in progress. The package that
 * owns it may swap `current` later (once its transaction host exists).
 */
export interface TransactionLink {
  current(): object | undefined;
}

interface Stand {
  root: object;
  link: TransactionLink;
}

/** Each `followTransaction()` stand-in, to the client under it and its link. */
const stands = new WeakMap<object, Stand>();

/**
 * A stand-in for `root` (an ORM client) that follows the transaction in progress: every
 * property read resolves on `link.current()`, the transaction client of this async context,
 * or on `root` when there is none. `stand.cat.create()` reads `cat` once, so the delegate (and
 * the call on it) belong to whichever client was current at that read.
 *
 * - A member the transaction client lacks (`$connect`, `$client`...) resolves on `root`.
 * - `override` (`[key, value]`) wins over both: a member the package defines itself.
 * - Functions are returned as they are, so a call through the stand-in has it as `this` and
 *   the members it reads follow the same rule.
 * - Everything else (`instanceof`, keys, writes, the prototype) is `root`'s. `Bun.inspect()`
 *   and `console.log()` show the client it resolves to.
 *
 * Outside a transaction a read costs the `current()` call and one read on `root`.
 */
export function followTransaction<T extends object>(
  root: T,
  link: TransactionLink,
  override?: readonly [PropertyKey, unknown],
): T {
  const [key0, value0] = override ?? [undefined, undefined];

  // An empty target, not `root`: a proxy over another proxy (a Prisma client is one) is several
  // times slower to read through. The traps below answer for `root` instead. Bun.inspect()
  // looks at a proxy's target, so the target carries the inspect hook.
  const target = {};

  Object.defineProperty(target, Symbol.for('nodejs.util.inspect.custom'), {
    value: () => link.current() ?? root,
    configurable: true,
  });

  const stand = new Proxy(target, {
    get(_target, key) {
      if (key === key0) return value0;

      const tx = link.current();

      if (tx === undefined) return Reflect.get(root, key);

      const value = Reflect.get(tx, key);

      return value === undefined ? Reflect.get(root, key) : value;
    },
    has(_target, key) {
      const tx = link.current();

      return key === key0 || (tx !== undefined && key in tx) || key in root;
    },
    getPrototypeOf: () => Reflect.getPrototypeOf(root),
    set: (_target, key, value) => Reflect.set(root, key, value),
    defineProperty: (_target, key, descriptor) => Reflect.defineProperty(root, key, descriptor),
    deleteProperty: (_target, key) => Reflect.deleteProperty(root, key),
    ownKeys: () => Reflect.ownKeys(root),
    getOwnPropertyDescriptor(_target, key) {
      const descriptor = Reflect.getOwnPropertyDescriptor(root, key);

      // The empty target has no such property, so it can only be reported as configurable.
      return descriptor && { ...descriptor, configurable: true };
    },
  }) as T;

  stands.set(stand, { root, link });

  return stand;
}

function standOf(value: unknown): Stand | undefined {
  return typeof value === 'object' && value !== null ? stands.get(value) : undefined;
}

/** Whether `value` is a `followTransaction()` stand-in. */
export function isStand(value: unknown): boolean {
  return standOf(value) !== undefined;
}

/** The client under a `followTransaction()` stand-in, or `value` itself. */
export function rootOf<T>(value: T): T {
  return (standOf(value)?.root ?? value) as T;
}

/**
 * What a `followTransaction()` stand-in resolves to here and now: the transaction client in
 * progress, else the client under it. Any other value is returned as it is.
 */
export function currentOf(value: unknown): unknown {
  const stand = standOf(value);

  return stand ? (stand.link.current() ?? stand.root) : value;
}
