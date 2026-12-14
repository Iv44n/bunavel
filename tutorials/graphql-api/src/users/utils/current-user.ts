import { UnauthorizedException } from 'bunavel';
import type { GraphQLContext } from 'bunavel/graphql';
import type { AuthUser } from '../interfaces/auth-user.interface';

/** The operation's user, as `AuthGuard` resolved it. Throws if a resolver forgot the guard. */
export function currentUser(context: GraphQLContext): AuthUser {
  const user = context.http.user;

  if (!user) throw new UnauthorizedException();

  return user;
}
