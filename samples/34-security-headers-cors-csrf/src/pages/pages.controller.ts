import { Controller, Get, Post, cspNonce, csrfField, type Ctx } from 'bunavel';

const html = (body: string) =>
  new Response(`<!doctype html><html><body>${body}</body></html>`, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });

/** Server-rendered pages: an inline script allowed by its nonce, and a form with a CSRF field. */
@Controller('/')
export class PagesController {
  @Get('/')
  home(ctx: Ctx<'/'>) {
    // Only a script carrying this response's nonce runs; the CSP gets 'nonce-…' for it.
    return html(`<h1>Settings</h1>
<form method="post" action="/settings">${csrfField(ctx)}
  <input name="nickname"><button>Save</button>
</form>
<script nonce="${cspNonce(ctx)}">document.querySelector('input').focus()</script>`);
  }

  // Reached only with a valid _csrf field (or header) that matches the csrf cookie.
  @Post('/settings')
  async save(ctx: Ctx<'/settings'>) {
    const form = await ctx.formData();

    return html(`<p>Saved ${Bun.escapeHTML(String(form.get('nickname') ?? ''))}</p>`);
  }
}
