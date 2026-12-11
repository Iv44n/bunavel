/**
 * Per-request overhead of idempotency keys and sessions, in process (app.handle(), no
 * network), with the memory stores. Each case runs BENCH_N requests (default 30,000) after a
 * warm-up; the table shows the mean per request and the difference from the same route in an
 * app without the module.
 *
 *   bun bench/idempotency-session.ts
 */
import { Bunavel, Controller, Get, Module, Post, type Application, type Ctx } from 'bunavel';
import { IdempotencyModule, Idempotent } from 'bunavel/idempotency';
import { SessionModule, session } from 'bunavel/session';

const N = Number(process.env.BENCH_N ?? 30_000);

@Controller('/i')
class Orders {
  @Post('/')
  @Idempotent()
  create() {
    return { ok: true, id: 42 };
  }
}

@Controller('/i')
class PlainOrders {
  @Post('/')
  create() {
    return { ok: true, id: 42 };
  }
}

@Controller('/s')
class Pages {
  @Get('/plain')
  plain() {
    return { ok: true };
  }
  @Get('/read')
  async read(ctx: Ctx<'/read'>) {
    return { user: (await session<{ user: string }>(ctx).get('user')) ?? null };
  }
  @Post('/write')
  async write(ctx: Ctx<'/write'>) {
    await session<{ n: number }>(ctx).set('n', Math.random());

    return { ok: true };
  }
}

async function app(imports: unknown[], orders: Function = Orders): Promise<Application> {
  @Module({ imports: imports as never[], controllers: [orders as never, Pages] })
  class M {}

  return Bunavel.create(M);
}

async function measure(fn: (i: number) => Promise<Response>): Promise<number> {
  for (let i = 0; i < 2000; i++) await (await fn(-i - 1)).arrayBuffer();

  const start = Bun.nanoseconds();

  for (let i = 0; i < N; i++) await (await fn(i)).arrayBuffer();

  return (Bun.nanoseconds() - start) / N;
}

const bare = await app([], PlainOrders);
const idem = await app([IdempotencyModule.forRoot({ maxBodySize: 1 << 20 })]);
const sess = await app([SessionModule.forRoot({ secret: 's'.repeat(32) })], PlainOrders);

const postI = (a: Application, key?: string) =>
  a.handle('/i', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    body: '{"amount":1}',
  });

// A session cookie for the read/write cases.
const login = await sess.handle('/s/write', { method: 'POST' });
const cookie = login.headers.get('set-cookie')!.split(';')[0]!;

const rows: Array<[string, number, number]> = [];
const base = {
  post: await measure(() => postI(bare)),
  get: await measure(() => bare.handle('/s/plain')),
  read: await measure(() => bare.handle('/s/plain', { headers: { cookie } })),
};

rows.push(['idempotency: no key', await measure(() => postI(idem)), base.post]);
const run = Bun.randomUUIDv7();

rows.push([
  'idempotency: miss (new key)',
  await measure((i) => postI(idem, `${run}-${i}`)),
  base.post,
]);
await postI(idem, 'same');
rows.push(['idempotency: hit (replay)', await measure(() => postI(idem, 'same')), base.post]);
rows.push(['session: no cookie, not read', await measure(() => sess.handle('/s/plain')), base.get]);
rows.push([
  'session: cookie, not read',
  await measure(() => sess.handle('/s/plain', { headers: { cookie } })),
  base.read,
]);
rows.push(['session: read (no cookie)', await measure(() => sess.handle('/s/read')), base.get]);
rows.push([
  'session: read (hit)',
  await measure(() => sess.handle('/s/read', { headers: { cookie } })),
  base.read,
]);
rows.push([
  'session: write (changed)',
  await measure(() => sess.handle('/s/write', { method: 'POST', headers: { cookie } })),
  base.read,
]);

console.log(`\n${N} requests each, mean per request (app.handle(), memory stores)\n`);
console.log('| case | per request | overhead |');
console.log('| --- | ---: | ---: |');

for (const [name, ns, against] of rows)
  console.log(
    `| ${name} | ${(ns / 1000).toFixed(2)} µs | ${((ns - against) / 1000).toFixed(2)} µs |`,
  );

console.log(
  `\nbaselines without the modules: POST ${(base.post / 1000).toFixed(2)} µs, GET ${(base.get / 1000).toFixed(2)} µs, GET with a cookie ${(base.read / 1000).toFixed(2)} µs`,
);
await Promise.all([bare.close(), idem.close(), sess.close()]);
