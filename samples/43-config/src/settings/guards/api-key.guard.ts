import { timingSafeEqual } from 'node:crypto';
import { Injectable, UnauthorizedException, inject, type CanActivate, type Context } from 'bunavel';
import { AppConfig } from '../../config';

/** Compares in constant time, so the response time doesn't reveal how much of the key matched. */
function safeEqual(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);

  // timingSafeEqual needs equal lengths; compare b with itself to spend the same time.
  return a.length === b.length ? timingSafeEqual(a, b) : !timingSafeEqual(b, b);
}

/** Lets a request through when its x-api-key header matches API_KEY from the config. */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly config = inject(AppConfig);

  canActivate(ctx: Context): boolean {
    if (!safeEqual(ctx.headers.get('x-api-key') ?? '', this.config.API_KEY)) {
      throw new UnauthorizedException('Invalid API key');
    }

    return true;
  }
}
