import type { ModuleImport, Token } from '@bunavel/core';
import type { Context } from '@bunavel/http';
import type { IdempotencyEvent } from './event.interface';
import type { IdempotencyStore, IdempotencyStoreFactory } from './store.interface';

export type Awaitable<T> = T | Promise<T>;

/** What to do with a duplicate that arrives while the first request is still running. */
export type InFlightPolicy =
  /** Answer 409 Conflict at once (the draft's advice): the client retries later. */
  | 'reject'
  /** Wait up to `wait` ms for the first to finish, then replay its response (else 409). */
  | { wait: number; interval?: number };

export interface IdempotencyModuleOptions {
  /** Where keys live. Default `memoryStore()`: one process only. */
  store?: IdempotencyStore | IdempotencyStoreFactory;
  /** How long a finished response is replayed, in ms. Default 24 hours. */
  ttl?: number;
  /** The request header carrying the key. Default `'Idempotency-Key'`. */
  header?: string;
  /** Answer 400 when the header is missing. Default false (the request runs unprotected). */
  required?: boolean;
  /**
   * Methods the global interceptor (`app.useGlobalInterceptors(IdempotencyInterceptor)`)
   * covers. Default `['POST', 'PATCH']`. `@Idempotent()` routes are covered whatever their method.
   */
  methods?: string[];
  /**
   * The request fingerprint a repeat must match (else 422). Default: a SHA-256 of the method,
   * the path and query, the scope and the body. `false` turns the check off.
   */
  fingerprint?: false | ((ctx: Context) => Awaitable<string>);
  /**
   * Whose keys these are: keys of different scopes never meet. Default: the authenticated
   * user's id (`ctx.user.id`, `.sub` or `.userId`), else one shared scope for anonymous requests.
   */
  scope?: (ctx: Context) => string | null | undefined;
  /**
   * How long a claim stays locked while its request runs, in ms (renewed every third of it
   * while the handler runs). After a crash, its key is free again this long after. Default 60 s.
   */
  lockTimeout?: number;
  /** Duplicates of a request still running. Default `'reject'` (409). */
  inFlight?: InFlightPolicy;
  /** Largest body stored, in bytes; a larger response runs but isn't stored. Default 1 MiB. */
  maxBodySize?: number;
  /** Store 4xx responses (other than a failed validation) as well as 2xx/3xx. Default true. */
  storeClientErrors?: boolean;
  /**
   * Statuses that release the key instead of being stored, so a retry runs again: answers
   * that mean "not now" rather than "no". Default 408, 409, 423, 425 and 429.
   */
  retryableStatuses?: number[];
  /**
   * Largest request body the fingerprint reads, in bytes (the route's own `maxBodySize` when
   * smaller). A keyed request with a larger body is answered 413 and doesn't run. Default 10 MiB.
   */
  maxRequestBodySize?: number;
  /**
   * How long a handler that outlived its response (a timeout, a disconnect) keeps its key
   * claimed, in ms; past it, renewal stops and the lock expires after lockTimeout. Default
   * 10 s: the app's default `shutdownTimeout`, which also caps how long the app waits for work
   * an abort left running. Set it to match when you change `app.shutdownTimeout`.
   */
  maxHeldWork?: number;
  /**
   * Response headers stored and replayed besides `content-type`, `content-language`,
   * `content-disposition`, `location`, `etag`, `last-modified`, `cache-control` and `retry-after`.
   * `set-cookie` is never stored.
   */
  headers?: string[];
  /** A page documenting your idempotency policy: the problem `type` and a `Link` header. */
  docsUrl?: string;
  /** Every claim, replay, conflict, release and store failure. */
  onEvent?: (event: IdempotencyEvent) => void;
}

export interface IdempotencyModuleAsyncOptions {
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (...deps: never[]) => Awaitable<IdempotencyModuleOptions>;
}

/** `@Idempotent()` options: override the module's for one route or controller. */
export interface IdempotentOptions {
  ttl?: number;
  required?: boolean;
  /**
   * A string adds a namespace to the scope (keys of `'payments'` never meet another route's);
   * a function replaces the module's scope.
   */
  scope?: string | ((ctx: Context) => string | null | undefined);
  fingerprint?: false | ((ctx: Context) => Awaitable<string>);
  inFlight?: InFlightPolicy;
}
