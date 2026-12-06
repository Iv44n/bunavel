import type { Context } from '../context';

export interface Interceptor {
  /** Onion-style: code before `next()` runs on the way in, after it on the way out. */
  intercept(ctx: Context, next: () => Promise<unknown>): unknown;
}
