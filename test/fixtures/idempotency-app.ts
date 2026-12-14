import {
  BadRequestException,
  Bunavel,
  Controller,
  Get,
  HttpException,
  Module,
  Patch,
  Post,
  UnprocessableEntityException,
  UseGuards,
  UseInterceptors,
  type Application,
  type Context,
  type Ctx,
} from 'bunavel';
import type { InterceptorNext } from 'bunavel';
import {
  IdempotencyModule,
  Idempotent,
  MemoryIdempotencyStore,
  type IdempotencyModuleOptions,
  type IdempotencyStore,
} from 'bunavel/idempotency';
import { z } from 'zod';
import { lazy } from './thenable';

/** What the routes did, reset after each test. */
export const t = { runs: 0, gate: undefined as Promise<void> | undefined };

class AsUser {
  canActivate(ctx: Context) {
    const id = ctx.req.headers.get('x-user');

    if (id) ctx.user = { id } as never;

    return true;
  }
}

/** Gives up on the rest of the chain after 30 ms; the handler keeps running. */
class Timeout {
  intercept(_ctx: Context, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(30) });
  }
}

/** Retries the rest of the chain once when it throws. */
class RetryOnce {
  async intercept(_ctx: Context, next: InterceptorNext) {
    try {
      return await next();
    } catch {
      return await next();
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

@Controller('/pay')
@UseGuards(AsUser)
class Payments {
  @Post('/')
  @Idempotent()
  async create(ctx: Ctx<'/'>) {
    t.runs++;

    if (t.gate) await t.gate;

    ctx.status(201).header('location', `/pay/${t.runs}`).header('x-run', String(t.runs));
    ctx.cookies.set('seen', String(t.runs));

    return { run: t.runs, body: await ctx.readBody() };
  }
  @Post('/required')
  @Idempotent({ required: true })
  required() {
    return { run: ++t.runs };
  }
  @Post('/fail')
  @Idempotent()
  fail() {
    if (++t.runs === 1) throw new Error('boom');

    return { run: t.runs };
  }
  @Post('/five')
  @Idempotent()
  five(ctx: Ctx<'/five'>) {
    ctx.status(++t.runs === 1 ? 503 : 200);

    return { run: t.runs };
  }
  @Post('/refused')
  @Idempotent()
  refused() {
    throw new UnprocessableEntityException(`refused ${++t.runs}`);
  }
  @Post('/status/:code')
  @Idempotent({ fingerprint: false })
  status(ctx: Ctx<'/status/:code'>) {
    if (++t.runs === 1) throw new HttpException(Number(ctx.params.code), 'not now');

    return { run: t.runs };
  }
  @Post('/invalid', { body: z.object({ amount: z.number() }) })
  @Idempotent()
  invalid(ctx: Ctx<'/invalid', { body: z.ZodObject<{ amount: z.ZodNumber }> }>) {
    return { run: ++t.runs, amount: ctx.body.amount };
  }
  @Post('/stream')
  @Idempotent()
  stream() {
    const n = ++t.runs;

    return new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(`run ${n}`));
        c.close();
      },
    });
  }
  @Post('/big')
  @Idempotent()
  big() {
    t.runs++;

    return 'x'.repeat(4096);
  }
  @Post('/wait')
  @Idempotent({ inFlight: { wait: 2000, interval: 5 } })
  async waits() {
    t.runs++;

    if (t.gate) await t.gate;

    return { run: t.runs };
  }
  @Post('/scoped')
  @Idempotent({ scope: 'payments' })
  scoped() {
    return { run: ++t.runs };
  }
  @Post('/bad')
  @Idempotent()
  bad() {
    t.runs++;
    throw new BadRequestException('nope');
  }
  @Post('/text')
  @Idempotent()
  text() {
    return `plain ${++t.runs}`;
  }
  @Post('/a')
  @Idempotent({ fingerprint: false })
  a() {
    return { route: 'a', run: ++t.runs };
  }
  @Post('/b')
  @Idempotent({ fingerprint: false })
  b() {
    return { route: 'b', run: ++t.runs };
  }
  @Post('/raw')
  @Idempotent()
  async raw(ctx: Ctx<'/raw'>) {
    t.runs++;

    return { text: await ctx.req.text() };
  }
  @Post('/slow')
  @UseInterceptors(Timeout)
  @Idempotent()
  async slow() {
    await sleep(100);

    return { run: ++t.runs };
  }
  @Post('/flaky')
  @UseInterceptors(RetryOnce)
  @Idempotent()
  flaky() {
    if (++t.runs === 1) throw new Error('transient');

    return { run: t.runs };
  }
  @Post('/flaky-inner')
  @Idempotent()
  @UseInterceptors(RetryOnce)
  flakyInner() {
    if (++t.runs === 1) throw new Error('transient');

    return { run: t.runs };
  }
  @Post('/slow-lazy')
  @UseInterceptors(Timeout)
  @Idempotent()
  slowLazy() {
    // A lazy thenable (a query builder), not a native promise.
    return lazy(async () => {
      await sleep(100);

      return { run: ++t.runs };
    });
  }
  @Post('/slow-outer')
  @Idempotent()
  @UseInterceptors(Timeout)
  async slowOuter() {
    await sleep(100);

    return { run: ++t.runs };
  }
  @Post('/slow-fail')
  @UseInterceptors(Timeout)
  @Idempotent()
  async slowFail() {
    await sleep(100);
    t.runs++;
    throw new Error('failed late');
  }
  @Post('/linger-outer')
  @Idempotent()
  @UseInterceptors(Timeout)
  async lingerOuter() {
    t.runs++;
    await sleep(400);
  }
  @Post('/linger')
  @UseInterceptors(Timeout)
  @Idempotent()
  async linger() {
    t.runs++;
    await sleep(400);
  }
  @Post('/own-timeout')
  @Idempotent()
  async ownTimeout() {
    t.runs++;
    throw new DOMException('upstream timed out', 'TimeoutError');
  }
  @Post('/flaky-text')
  @Idempotent()
  @UseInterceptors(RetryOnce)
  async flakyText(ctx: Ctx<'/flaky-text'>) {
    const body = await ctx.readBody();

    if (++t.runs === 1) throw new Error('transient');

    return { run: t.runs, body };
  }
  @Post('/gzipped')
  @Idempotent()
  gzipped() {
    t.runs++;

    return new Response(Bun.gzipSync('hello hello hello'), {
      status: 201,
      statusText: 'Made It',
      headers: { 'content-encoding': 'gzip', 'content-type': 'text/plain' },
    });
  }
}

@Controller('/global')
class Global {
  @Post('/')
  create() {
    return { run: ++t.runs };
  }
  @Patch('/')
  patch() {
    return { run: ++t.runs };
  }
  @Get('/')
  read() {
    return { run: ++t.runs };
  }
}

/** A memory store whose every call takes a round trip, like Redis or SQL. */
export function slowStore(): IdempotencyStore {
  const inner = new MemoryIdempotencyStore({ sweepInterval: 0 });
  const later = <T>(fn: () => Promise<T>) => Bun.sleep(2).then(fn);

  return {
    claim: (k, f, l) => later(() => inner.claim(k, f, l)),
    get: (k) => later(() => inner.get(k)),
    complete: (k, tok, r, ttl) => later(() => inner.complete(k, tok, r, ttl)),
    release: (k, tok) => later(() => inner.release(k, tok)),
    renew: (k, tok, l) => later(() => inner.renew(k, tok, l)),
  };
}

export const apps: Application[] = [];

/** Closes the apps of a test and resets `t`. */
export async function cleanup(): Promise<void> {
  t.runs = 0;
  t.gate = undefined;

  while (apps.length) await apps.pop()!.close();
}

export async function make(
  options: IdempotencyModuleOptions = {},
  setup?: (app: Application) => void,
): Promise<Application> {
  @Module({
    imports: [IdempotencyModule.forRoot({ maxBodySize: 1024, ...options })],
    controllers: [Payments, Global],
  })
  class M {}
  const app = await Bunavel.create(M);

  setup?.(app);
  apps.push(app);

  return app;
}

export const post = (
  app: Application,
  path: string,
  key: string | undefined,
  body: unknown = { amount: 1 },
  headers: Record<string, string> = {},
) =>
  app.handle(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(key === undefined ? {} : { 'idempotency-key': key }),
      ...headers,
    },
    body: JSON.stringify(body),
  });

/** A POST with a body of its own (a form, bytes, text). */
export const send = (
  app: Application,
  path: string,
  key: string,
  body: string | Uint8Array | FormData,
  headers: Record<string, string> = {},
) => app.handle(path, { method: 'POST', headers: { 'idempotency-key': key, ...headers }, body });
