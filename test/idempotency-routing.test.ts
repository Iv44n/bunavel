import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Module, Post, Version, type Application } from 'bunavel';
import { IdempotencyModule, Idempotent } from 'bunavel/idempotency';
import { lazy, type Lazy } from './fixtures/thenable';

let runs = 0;
const queries: Lazy<unknown>[] = [];
const apps: Application[] = [];

afterEach(async () => {
  runs = 0;

  while (apps.length) await apps.pop()!.close();
});

@Controller('/orders')
class Orders {
  @Post('/')
  @Version('1')
  @Idempotent({ fingerprint: false })
  v1() {
    return { v: 1, run: ++runs };
  }
  @Post('/')
  @Version('2')
  @Idempotent({ fingerprint: false })
  v2() {
    return { v: 2, run: ++runs };
  }
  @Post('/lazy')
  @Idempotent({ fingerprint: false })
  query() {
    const query = lazy(() => ({ run: ++runs }));

    queries.push(query);

    return query;
  }
}

async function make(setup: (app: Application) => void): Promise<Application> {
  @Module({ imports: [IdempotencyModule.forRoot()], controllers: [Orders] })
  class M {}
  const app = await Bunavel.create(M);

  setup(app);
  apps.push(app);

  return app;
}

const post = (app: Application, path: string, headers: Record<string, string> = {}) =>
  app.handle(path, { method: 'POST', headers: { 'idempotency-key': 'k', ...headers } });

describe('idempotency keys and the served route', () => {
  test('URI versions and the global prefix: a key per served route', async () => {
    const app = await make((a) => {
      a.setGlobalPrefix('api');
      a.enableVersioning({ type: 'uri' });
    });

    expect(await (await post(app, '/api/v1/orders')).json()).toEqual({ v: 1, run: 1 });
    expect(await (await post(app, '/api/v2/orders')).json()).toEqual({ v: 2, run: 2 });
    const again = await post(app, '/api/v1/orders');

    expect(again.headers.get('idempotent-replayed')).toBe('true');
    expect(await again.json()).toEqual({ v: 1, run: 1 });
  });

  test('header versions share a template but not a key', async () => {
    const app = await make((a) => {
      a.enableVersioning({ type: 'header', header: 'X-API-Version' });
    });
    const v1 = await post(app, '/orders', { 'x-api-version': '1' });

    expect(await v1.json()).toEqual({ v: 1, run: 1 });
    const v2 = await post(app, '/orders', { 'x-api-version': '2' });

    expect(await v2.json()).toEqual({ v: 2, run: 2 });
  });

  test('a handler returning a lazy thenable: run once, stored, then replayed', async () => {
    queries.length = 0;
    const app = await make((a) => a.enableVersioning({ type: 'header', header: 'X-API-Version' }));

    expect(await (await post(app, '/orders/lazy')).json()).toEqual({ run: 1 });
    expect(queries.map((q) => q.calls)).toEqual([1]);
    const again = await post(app, '/orders/lazy');

    expect(again.headers.get('idempotent-replayed')).toBe('true');
    expect(await again.json()).toEqual({ run: 1 });
    expect(queries.map((q) => q.calls)).toEqual([1]);
  });
});
