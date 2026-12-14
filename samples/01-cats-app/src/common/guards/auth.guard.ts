import { UnauthorizedException, type CanActivate, type Context } from 'bunavel';
import { IS_PUBLIC } from '../decorators/public.decorator';
import type { User } from '../interfaces/user.interface';

// Demo tokens. A real app would look the token up in a database or verify a JWT.
const USERS_BY_TOKEN = new Map<string, User>([
  ['admin-token', { id: '1', name: 'Ada', roles: ['admin'] }],
  ['user-token', { id: '2', name: 'Bob', roles: ['user'] }],
]);

export class AuthGuard implements CanActivate {
  canActivate(ctx: Context): boolean {
    const token = ctx.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
    const user = token ? USERS_BY_TOKEN.get(token) : undefined;

    // Typed through the Register augmentation in interfaces/user.interface.ts.
    if (user) ctx.user = user;

    if (user || ctx.route.metadata.get(IS_PUBLIC)) return true;

    throw new UnauthorizedException('A valid bearer token is required', {
      headers: { 'www-authenticate': 'Bearer' },
    });
  }
}
