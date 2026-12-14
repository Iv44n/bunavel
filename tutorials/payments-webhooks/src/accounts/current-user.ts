import { UnauthorizedException } from 'bunavel';
import type { User } from './interfaces/user.interface';

/** The signed-in user. AuthGuard already refused anonymous requests; this narrows the type. */
export function currentUser(ctx: { user?: User | undefined }): User {
  if (!ctx.user) throw new UnauthorizedException();

  return ctx.user;
}
