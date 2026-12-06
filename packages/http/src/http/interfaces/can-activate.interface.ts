import type { Context } from '../context';

export interface CanActivate {
  canActivate(ctx: Context): boolean | Promise<boolean>;
}
