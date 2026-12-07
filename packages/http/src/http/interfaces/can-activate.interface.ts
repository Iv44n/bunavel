import type { Context } from '../context';

/** A guard. `C` is the context it is written for: `Context` (HTTP) unless a transport says otherwise. */
export interface CanActivate<C = Context> {
  canActivate(ctx: C): boolean | Promise<boolean>;
}
