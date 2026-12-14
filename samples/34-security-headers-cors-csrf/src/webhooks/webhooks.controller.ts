import { Controller, Post, SkipCsrf, UnauthorizedException, inject, type Ctx } from 'bunavel';
import { safeEqual } from 'bunavel/auth';
import { WEBHOOK_SECRET } from './webhooks.config';

/**
 * A payment provider posts here from its servers, with no cookies and no CSRF token: the route
 * skips CSRF and checks the provider's HMAC signature instead. This shows only the signature;
 * `bunavel/webhooks` also rejects replays and old timestamps (see /docs/http/webhooks-receiving).
 */
@Controller('/webhooks')
export class WebhooksController {
  private readonly secret = inject(WEBHOOK_SECRET);

  @Post('/payments')
  @SkipCsrf()
  async payment(ctx: Ctx<'/payments'>) {
    const body = await ctx.req.text();
    const expected = new Bun.CryptoHasher('sha256', this.secret).update(body).digest('hex');

    // Constant time, over the bytes: different lengths are refused without leaking where.
    if (!safeEqual(ctx.headers.get('x-signature') ?? '', expected))
      throw new UnauthorizedException('Bad signature');

    return { received: true };
  }
}
