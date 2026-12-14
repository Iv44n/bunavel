import { UnauthorizedException, type CanActivate, type Context } from 'bunavel';

/** Writes need `Authorization: Bearer <API_TOKEN>` (default `secret`). */
export class ApiKeyGuard implements CanActivate {
  canActivate(ctx: Context): boolean {
    const token = process.env.API_TOKEN ?? 'secret';

    if (ctx.headers.get('authorization') !== `Bearer ${token}`) throw new UnauthorizedException();

    return true;
  }
}
