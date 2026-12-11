import { runInCall, runOutsideCall } from '@bunavel/core/internal';
import type { GraphQLContext } from '../interfaces/graphql-context.interface';

/**
 * A batch function's answer: values in the order of `keys` (an Error for a key that failed,
 * undefined/null for a missing one), or a Map from key to value (missing keys give undefined).
 */
export type BatchResult<K, V> = ReadonlyArray<V | Error> | ReadonlyMap<K, V>;

export interface LoaderOptions<K> {
  /** Largest batch passed to the batch function at once (default: no limit). */
  maxBatchSize?: number;
  /** Remember each key's result for the rest of the request (default true). */
  cache?: boolean;
  /** The cache key of a key, for keys that aren't primitives: `(k) => k.id`. */
  cacheKey?: (key: K) => unknown;
}

/** A loader's definition; `context.loader(def)` gives the request's instance of it. */
export interface LoaderDef<K, V> {
  readonly batch: (
    keys: K[],
    context: GraphQLContext,
  ) => BatchResult<K, V> | Promise<BatchResult<K, V>>;
  readonly options: LoaderOptions<K>;
}

/**
 * Defines a batching loader: every `load(key)` made while resolving one level of a query
 * goes to `batch` in a single call, and each key is loaded once per request. Typically a
 * field of the service that owns the data:
 *
 *   class Users {
 *     readonly byId = defineLoader((ids: string[]) => this.repo.findMany(ids), { cacheKey: (id) => id });
 *   }
 *   @ResolveField(() => User) @Parent() @Context()
 *   author(post: Post, context: GraphQLContext) { return context.loader(this.users.byId).load(post.authorId); }
 */
export function defineLoader<K, V>(
  batch: LoaderDef<K, V>['batch'],
  options: LoaderOptions<K> = {},
): LoaderDef<K, V> {
  if (typeof batch !== 'function') throw new TypeError('defineLoader(): expected a batch function');

  const max = options.maxBatchSize;

  if (max !== undefined && !(Number.isInteger(max) && max > 0))
    throw new TypeError(`defineLoader(): maxBatchSize must be a positive integer, got ${max}`);

  return { batch, options };
}

type Pending<K, V> = { key: K; resolve: (v: V) => void; reject: (e: unknown) => void };

const resolved = Promise.resolve();

/** One request's instance of a LoaderDef: batches loads and caches their results. */
export class Loader<K, V> {
  private readonly cache = new Map<unknown, Promise<V>>();
  private queue: Pending<K, V>[] = [];

  constructor(
    private readonly def: LoaderDef<K, V>,
    private readonly context: GraphQLContext,
  ) {}

  load(key: K): Promise<V> {
    const useCache = this.def.options.cache !== false;
    const id = this.def.options.cacheKey ? this.def.options.cacheKey(key) : key;

    if (useCache) {
      const hit = this.cache.get(id);

      if (hit) return hit;
    }

    const promise = new Promise<V>((resolve, reject) => {
      if (this.queue.length === 0) this.schedule();

      this.queue.push({ key, resolve, reject });
    });

    if (useCache) this.cache.set(id, promise);

    return promise;
  }

  /** Loads several keys; a key that failed gives its Error in place of a value. */
  loadMany(keys: readonly K[]): Promise<Array<V | Error>> {
    return Promise.all(
      keys.map((k) =>
        this.load(k).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e)))),
      ),
    );
  }

  /** Puts a value in the cache (no effect if the key is already there). */
  prime(key: K, value: V): this {
    const id = this.def.options.cacheKey ? this.def.options.cacheKey(key) : key;

    if (!this.cache.has(id)) this.cache.set(id, Promise.resolve(value));

    return this;
  }

  /** Forgets a key (after a mutation changed it), or every key. */
  clear(key?: K): this {
    if (key === undefined) this.cache.clear();
    else this.cache.delete(this.def.options.cacheKey ? this.def.options.cacheKey(key) : key);

    return this;
  }

  /**
   * Dispatches after the current job and the promise jobs it queued, so loads made by every
   * sibling resolver (synchronous or not yet awaiting anything) join the same batch.
   */
  private schedule(): void {
    void resolved.then(() => process.nextTick(() => this.dispatchInRequest()));
  }

  /**
   * The batch serves every resolver that joined it, so it runs as the HTTP request's call
   * (aborted when the client goes away), not as the resolver call that loaded first: one
   * field's abort (its interceptor's timeout) doesn't fail the others' loads.
   */
  private dispatchInRequest(): void {
    // A loader built by hand (no request): outside any call.
    const http = this.context.http as GraphQLContext['http'] | undefined;

    if (http) runInCall(http, () => this.dispatch());
    else runOutsideCall(() => this.dispatch());
  }

  private dispatch(): void {
    const queue = this.queue;

    this.queue = [];
    const max = this.def.options.maxBatchSize ?? queue.length;

    for (let i = 0; i < queue.length; i += max) void this.run(queue.slice(i, i + max));
  }

  private async run(batch: Pending<K, V>[]): Promise<void> {
    const fail = (error: unknown) => {
      for (const p of batch) {
        this.clearFailed(p.key);
        p.reject(error);
      }
    };

    let result: BatchResult<K, V>;

    try {
      result = await this.def.batch(
        batch.map((p) => p.key),
        this.context,
      );
    } catch (error) {
      fail(error);

      return;
    }

    if (result instanceof Map) {
      for (const p of batch) p.resolve(result.get(p.key) as V);

      return;
    }

    const list = result as ReadonlyArray<V | Error>;

    if (!Array.isArray(list) || list.length !== batch.length) {
      fail(
        new TypeError(
          `A loader's batch function must return an array with one value per key (${batch.length}), or a Map; got ${Array.isArray(list) ? `${list.length} values` : typeof list}`,
        ),
      );

      return;
    }

    batch.forEach((p, i) => {
      const value = list[i];

      if (value instanceof Error) {
        this.clearFailed(p.key);
        p.reject(value);
      } else p.resolve(value as V);
    });
  }

  /** A failed key isn't cached, so a later load retries it. */
  private clearFailed(key: K): void {
    this.cache.delete(this.def.options.cacheKey ? this.def.options.cacheKey(key) : key);
  }
}
