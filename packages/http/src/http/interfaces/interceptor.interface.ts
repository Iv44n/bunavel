import type { Context } from '../context';

export interface Interceptor<C = Context> {
  /** Onion-style: code before `next()` runs on the way in, after it on the way out. */
  intercept(ctx: C, next: () => Promise<unknown>): unknown;
}
