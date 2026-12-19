import {
  Bunavel,
  Controller,
  Get,
  Module,
  NotFoundException,
  Post,
  Sse,
  UseGuards,
  UseInterceptors,
  type Application,
  type Ctx,
} from 'bunavel';
import {
  CacheAuthorized,
  CacheInterceptor,
  CacheKey,
  CacheModule,
  CacheTags,
  CacheTTL,
  CacheVary,
  NoCache,
  RedisModule,
  type CacheOptions,
} from 'bunavel/redis';
import { Safety } from './cache-http-safety';
import { AsUser, run, t } from './cache-http-state';

export { runs, t } from './cache-http-state';

@Controller('/c')
@UseInterceptors(CacheInterceptor)
class Cached {
  @Get('/plain')
  plain(ctx: Ctx<'/plain'>) {
    ctx.header('etag', '"v1"');
    ctx.header('x-run', 'yes');

    return { n: run('plain'), query: ctx.query };
  }
  @Post('/plain')
  post() {
    return { n: run('post') };
  }
  @Get('/missing')
  missing() {
    run('missing');
    throw new NotFoundException();
  }
  @Get('/created')
  created(ctx: Ctx<'/created'>) {
    ctx.status(500);

    return { n: run('created') };
  }
  @Get('/private')
  private(ctx: Ctx<'/private'>) {
    ctx.header('cache-control', 'private, max-age=60');

    return { n: run('private') };
  }
  @Get('/no-store')
  noStore() {
    return Response.json({ n: run('no-store') }, { headers: { 'Cache-Control': 'no-store' } });
  }
  @Get('/cookie')
  cookie(ctx: Ctx<'/cookie'>) {
    ctx.cookies.set('seen', '1');

    return { n: run('cookie') };
  }
  @Get('/response')
  response() {
    return new Response(`text ${run('response')}`, {
      status: 200,
      headers: { 'content-type': 'text/plain', 'x-own': '1' },
    });
  }
  @Get('/empty')
  empty() {
    run('empty');

    return null;
  }
  @Get('/stream')
  stream() {
    run('stream');

    return new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('streamed'));
        c.close();
      },
    });
  }
  @Get('/big')
  big() {
    return 'x'.repeat(2048) + run('big');
  }
  @Get('/big-response')
  bigResponse() {
    const n = run('big-response');

    return new Response(
      new ReadableStream({
        start(c) {
          for (let i = 0; i < 4; i++) c.enqueue(new TextEncoder().encode('y'.repeat(1024)));

          c.enqueue(new TextEncoder().encode(String(n)));
          c.close();
        },
      }),
    );
  }
  @Sse('/events')
  async *events() {
    run('events');
    yield { data: 'tick' };
  }
  @Get('/ttl')
  @CacheTTL(0.05)
  ttl() {
    return { n: run('ttl') };
  }
  @Get('/fixed')
  @CacheKey('fixed-key')
  fixed() {
    return { n: run('fixed') };
  }
  @Get('/users/:id')
  @CacheTags((ctx: Ctx<'/users/:id'>) => [`user:${ctx.params.id}`])
  user(ctx: Ctx<'/users/:id'>) {
    return { id: ctx.params.id, n: run(`user:${ctx.params.id}`) };
  }
  @Get('/lang')
  @CacheVary({ headers: ['accept-language'] })
  lang(ctx: Ctx<'/lang'>) {
    return { lang: ctx.req.headers.get('accept-language'), n: run('lang') };
  }
  @Get('/me')
  @UseGuards(AsUser)
  me(ctx: Ctx<'/me'>) {
    return { user: ctx.user, n: run('me') };
  }
  @Get('/mine')
  @UseGuards(AsUser)
  @CacheAuthorized()
  @CacheVary({ by: (ctx) => (ctx.user as { id: string } | undefined)?.id })
  mine(ctx: Ctx<'/mine'>) {
    return { user: ctx.user, n: run('mine') };
  }
  @Get('/off')
  @NoCache()
  off() {
    return { n: run('off') };
  }
  @Get('/slow')
  async slow() {
    const n = run('slow');

    await t.gate;

    return { n };
  }
  @Get('/slow-private')
  async slowPrivate(ctx: Ctx<'/slow-private'>) {
    const n = run('slow-private');

    await t.gate;
    ctx.header('cache-control', 'private');

    return { n };
  }
  @Get('/slow-fail')
  async slowFail() {
    const n = run('slow-fail');

    await t.gate;

    if (n === 1) throw new Error('first fails');

    return { n };
  }
}

@Controller('/g')
class Global {
  @Get('/one')
  one() {
    return { n: run('g-one') };
  }
  @Get('/twice')
  @UseInterceptors(CacheInterceptor)
  twice() {
    return { n: run('g-twice') };
  }
  @Get('/off')
  @NoCache()
  off() {
    return { n: run('g-off') };
  }
}

const apps: Application[] = [];

export async function cleanup(): Promise<void> {
  t.runs.clear();
  t.gate = undefined;

  while (apps.length) await apps.pop()!.close();
}

export async function make(
  options: CacheOptions = {},
  { global = false, redisUrl }: { global?: boolean; redisUrl?: string } = {},
): Promise<Application> {
  @Module({
    imports: [
      ...(redisUrl ? [RedisModule.forRoot(redisUrl)] : []),
      CacheModule.forRoot({ http: { maxBodySize: 1024 }, ...options }),
    ],
    controllers: [Cached, Global, Safety],
  })
  class M {}
  const app = await Bunavel.create(M);

  if (global) app.useGlobalInterceptors(CacheInterceptor);

  apps.push(app);

  return app;
}

export const get = (app: Application, path: string, headers: Record<string, string> = {}) =>
  app.handle(path, { headers });
