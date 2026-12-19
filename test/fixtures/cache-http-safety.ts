import { Controller, Get, Head, UseGuards, UseInterceptors, type Ctx } from 'bunavel';
import { CacheInterceptor, CacheKey, CacheTags, CacheVary } from 'bunavel/redis';
import { AsUser, run, t } from './cache-http-state';

/** Routes for the route cache's cross-request safety. */
@Controller('/s')
@UseInterceptors(CacheInterceptor)
export class Safety {
  @Get('/hello')
  hello(ctx: Ctx<'/hello'>) {
    return `hello ${ctx.cookies.get('sid') ?? 'anon'} ${run('hello')}`;
  }
  @Get('/whoami')
  @UseGuards(AsUser)
  whoami(ctx: Ctx<'/whoami'>) {
    return { user: ctx.user, n: run('whoami') };
  }
  @Get('/head-branch')
  headBranch(ctx: Ctx<'/head-branch'>) {
    run('head-branch');

    return ctx.req.method === 'HEAD' ? null : { full: true };
  }
  @Head('/explicit')
  explicitHead() {
    run('explicit-head');

    return null;
  }
  @Get('/explicit')
  explicit() {
    return { n: run('explicit') };
  }
  @Get('/located')
  located(ctx: Ctx<'/located'>) {
    ctx.header('location', `http://${new URL(ctx.req.url).host}/next`);

    return { n: run('located') };
  }
  @Get('/vary-lang')
  varyLang(ctx: Ctx<'/vary-lang'>) {
    ctx.header('vary', 'Accept-Language, Accept-Encoding');

    return { lang: ctx.req.headers.get('accept-language'), n: run('vary-lang') };
  }
  @Get('/vary-lang-keyed')
  @CacheVary({ headers: ['accept-language'] })
  varyLangKeyed(ctx: Ctx<'/vary-lang-keyed'>) {
    ctx.header('vary', 'Accept-Language');

    return { lang: ctx.req.headers.get('accept-language'), n: run('vary-lang-keyed') };
  }
  @Get('/cat/:id')
  @CacheKey((ctx: Ctx<'/cat/:id'>) => `cat:${ctx.params.id}`)
  cat(ctx: Ctx<'/cat/:id'>) {
    return { id: ctx.params.id, n: run('cat') };
  }
  @Get('/flaky-status')
  flakyStatus(ctx: Ctx<'/flaky-status'>) {
    // Not modified the first time: a status, not the route's choice.
    if (run('flaky-status') === 1) {
      ctx.status(304);

      return null;
    }

    return { ok: true };
  }
  @Get('/slow-tagged')
  @CacheTags(['slow'])
  async slowTagged() {
    const n = run('slow-tagged');

    await t.gate;

    return { n };
  }
}
