import { timingSafeEqual } from 'node:crypto';
import { Injectable, UnauthorizedException, inject, type CanActivate, type Context } from 'bunavel';
import { ADMIN_TOKEN } from '../../app.constants';

/** Lets a request through when x-admin-token matches ADMIN_TOKEN, compared in constant time. */
@Injectable()
export class AdminGuard implements CanActivate {
  private readonly token = Buffer.from(inject(ADMIN_TOKEN));

  canActivate(ctx: Context): boolean {
    const given = Buffer.from(ctx.headers.get('x-admin-token') ?? '');
    const ok = given.length === this.token.length && timingSafeEqual(given, this.token);

    if (!ok) throw new UnauthorizedException('Invalid admin token');

    return true;
  }
}
