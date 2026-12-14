import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { UnsubscribeQuery } from './dto/user.dto';
import { UsersService } from './users.service';

type WithToken = { query: typeof UnsubscribeQuery };

function page(title: string, body: string, status = 200): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body style="font-family:sans-serif"><h1>${title}</h1>${body}</body></html>`;

  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

/**
 * The unsubscribe link from every email. GET only shows a button, because mail scanners open
 * links; the change is a POST, from that button or from a mail client's one-click unsubscribe.
 * There is no rate limit here: tokens are signed, so guessing one is hopeless, and one-click
 * requests come from a few mail providers' servers, which a per-IP limit would block.
 */
@Controller('/unsubscribe')
export class UnsubscribeController {
  private readonly users = inject(UsersService);

  @Get('/', { query: UnsubscribeQuery })
  confirm(ctx: Ctx<'/', WithToken>) {
    // The token matched UnsubscribeQuery's pattern (digits, a dot, base64url), so it is safe to
    // put in the page as is.
    return page(
      'Unsubscribe from the Acme digest?',
      `<form method="post" action="/unsubscribe?token=${ctx.query.token}"><button>Unsubscribe</button></form>`,
    );
  }

  @Post('/', { query: UnsubscribeQuery })
  unsubscribe(ctx: Ctx<'/', WithToken>) {
    if (!this.users.unsubscribe(ctx.query.token))
      return page('Link not valid', '<p>This unsubscribe link is not valid.</p>', 404);

    return page('You are unsubscribed', '<p>You will not get the daily digest anymore.</p>');
  }
}
