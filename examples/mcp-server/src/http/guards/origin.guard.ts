import { ForbiddenException, Injectable, inject, type CanActivate, type Context } from 'bunavel';
import { HTTP_CONFIG } from '../http.config';

/**
 * Refuses requests whose `Origin` header names a site that isn't allowed, as the MCP spec
 * requires: without it, a web page could reach a local server through DNS rebinding.
 * Requests without an Origin (MCP clients that aren't browsers) pass.
 */
@Injectable()
export class OriginGuard implements CanActivate {
  private readonly config = inject(HTTP_CONFIG);

  canActivate(ctx: Context): boolean {
    const origin = ctx.headers.get('origin');

    if (origin !== null && !this.config.allowedOrigins.includes(origin)) {
      throw new ForbiddenException('Origin not allowed');
    }

    return true;
  }
}
