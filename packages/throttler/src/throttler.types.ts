import type { Context } from '@bunavel/http';

export type Awaitable<T> = T | Promise<T>;

/** A limit per request: a number, or computed from the request (per-plan limits). */
export type Limit = number | ((ctx: Context) => number);

/** Where a skip was declared: a method's skip always wins over its controller's. */
export type SkipLevel = 'class' | 'method';

export type Decorator = (
  target: unknown,
  ctx: ClassDecoratorContext | ClassMethodDecoratorContext,
) => void;

/**
 * Which proxies to believe about the client's address:
 * - `false` (default): the socket's peer address, from `server.requestIP()`. Headers are
 *   ignored, since any client can send them.
 * - a number `n` (or `true` for 1): you run `n` proxies that each append to
 *   X-Forwarded-For; the client is the entry the outermost one added (`n`-th from the right).
 *   Anything further left was written by the client and is ignored.
 * - `{ header }`: a single-value header your CDN sets and strips from client requests,
 *   such as `cf-connecting-ip` (Cloudflare), `fly-client-ip` or nginx's `x-real-ip`.
 */
export type TrustProxy = boolean | number | { header: string };
