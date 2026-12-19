import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Get,
  InjectionToken,
  Injectable,
  Module,
  UseInterceptors,
  inject,
  type Application,
  type Context,
  type Interceptor,
  type InterceptorNext,
} from 'bunavel';
import {
  HTTP_CLIENT_OPTIONS,
  HttpClient,
  HttpClientModule,
  HttpClients,
  HttpNetworkError,
  InjectHttpClient,
  type HttpClientModuleOptions,
} from 'bunavel/http-client';
import { MockTransport } from 'bunavel/http-client/testing';
import { Test } from 'bunavel/testing';
import { aborted, base, resetServer, seen, waitFor } from './fixtures/http-client-server';

const apps: Application[] = [];
const BASE = new InjectionToken<string>('BASE');

beforeEach(resetServer);
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function boot(imports: unknown[], providers: unknown[] = [], controllers: unknown[] = []) {
  @Module({
    imports: imports as never[],
    providers: providers as never[],
    controllers: controllers as never[],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return app;
}

@Injectable()
class Billing {
  @InjectHttpClient('stripe') readonly stripe!: HttpClient;
  @InjectHttpClient() readonly http!: HttpClient;
  readonly plain = inject(HttpClient);
}

describe('HttpClientModule', () => {
  test('forRoot: a default client and named clients, injected by name', async () => {
    const app = await boot(
      [
        HttpClientModule.forRoot({
          baseUrl: base,
          headers: { 'x-app': 'a' },
          clients: {
            stripe: { baseUrl: `${base}/stripe`, headers: { authorization: 'Bearer sk' } },
          },
        }),
      ],
      [Billing],
    );
    const billing = app.get(Billing);

    expect(billing.http).toBe(billing.plain);
    expect(billing.stripe.name).toBe('stripe');
    expect(app.get(HttpClients).names).toEqual(['default', 'stripe']);

    await billing.stripe.get('/charges', { throwOnStatus: false });
    await billing.http.get('/user');

    expect(seen.map((s) => s.path)).toEqual(['/stripe/charges', '/user']);
    // Named clients start from the default client's options.
    expect(seen[0]!.headers.get('x-app')).toBe('a');
    expect(seen[0]!.headers.get('authorization')).toBe('Bearer sk');
    expect(seen[1]!.headers.get('authorization')).toBeNull();
  });

  test('forRootAsync: options from a factory with injected dependencies', async () => {
    @Module({
      providers: [{ provide: BASE, useValue: base }],
      exports: [BASE],
    })
    class ConfigModule {}

    const app = await boot([
      HttpClientModule.forRootAsync({
        imports: [ConfigModule],
        inject: [BASE],
        useFactory: async (url: string): Promise<HttpClientModuleOptions> => ({
          clients: { api: { baseUrl: url } },
        }),
      }),
    ]);
    const res = await app.get(HttpClients).get('api').get<{ name: string }>('/user');

    expect(res.data.name).toBe('Ada');
    expect(app.get(HTTP_CLIENT_OPTIONS).clients?.api?.baseUrl).toBe(base);
  });

  test('an unknown client name fails when the class is built, naming the clients there are', async () => {
    @Injectable()
    class Wrong {
      @InjectHttpClient('nope') readonly http!: HttpClient;
    }

    expect(boot([HttpClientModule.forRoot()], [Wrong])).rejects.toThrow(
      "HttpClientModule has no client 'nope'; it has 'default'",
    );
  });

  test("bad options fail in forRoot(); 'default' can't name a client", () => {
    expect(() => HttpClientModule.forRoot({ timeout: -1 })).toThrow(/timeout/);
    expect(() => HttpClientModule.forRoot({ clients: { default: {} } })).toThrow(/default client/);
  });
});

describe('cancellation', () => {
  class Deadline implements Interceptor {
    intercept(_ctx: Context, next: InterceptorNext) {
      return next({ signal: AbortSignal.timeout(50) });
    }
  }

  @Controller('/proxy')
  class ProxyController {
    private readonly http = inject(HttpClient);

    @Get('/slow')
    @UseInterceptors(Deadline)
    async slow() {
      return (await this.http.get('/slow', { query: { ms: 2000 } })).data;
    }

    @Get('/detached')
    @UseInterceptors(Deadline)
    async detached() {
      return (
        await this.http.get('/slow', { query: { ms: 150 }, cancelWithCall: false, timeout: '1s' })
      ).data;
    }

    @Get('/missing')
    async missing() {
      return (await this.http.get('/missing')).data;
    }
  }

  test("an upstream's 404 reaching a route answers 500, not 404", async () => {
    const app = await boot([HttpClientModule.forRoot({ baseUrl: base })], [], [ProxyController]);

    expect((await app.handle('/proxy/missing')).status).toBe(500);
  });

  test("the call's abort cancels the outbound request, without passing a signal", async () => {
    const app = await boot([HttpClientModule.forRoot({ baseUrl: base })], [], [ProxyController]);
    const started = performance.now();
    const res = await app.handle('/proxy/slow');

    expect(res.status).toBe(503);
    expect(performance.now() - started).toBeLessThan(1000);
    await waitFor(() => aborted.has('/slow'), 'the upstream to see the abort');
  });

  test('cancelWithCall: false lets the request outlive the call', async () => {
    const app = await boot([HttpClientModule.forRoot({ baseUrl: base })], [], [ProxyController]);
    const res = await app.handle('/proxy/detached');

    expect(res.status).toBe(503);
    await waitFor(() => seen.length === 1, 'the request');
    await Bun.sleep(200);
    expect(aborted.has('/slow')).toBe(false);
  });
});

describe('MockTransport', () => {
  test('in a testing module: named clients inherit the transport', async () => {
    const mock = new MockTransport().get('/v1/charges/ch_1', { json: { id: 'ch_1' } });
    const module = await Test.createTestingModule({
      imports: [
        HttpClientModule.forRoot({
          transport: mock.transport,
          clients: { stripe: { baseUrl: 'https://api.stripe.com/v1' } },
        }),
      ],
      providers: [Billing],
    }).compile();

    apps.push(module);
    expect((await module.get(Billing).stripe.get('/charges/ch_1')).data).toEqual({ id: 'ch_1' });
  });

  test('answers routes in order, records requests, and limits by times', async () => {
    const mock = new MockTransport()
      .get('/v1/users/1', { json: { id: 1 } })
      .post('/v1/charges', { status: 503 }, { times: 1 })
      .post('/v1/charges', (req) => Response.json({ got: req.headers.get('idempotency-key') }));
    const http = new HttpClient({
      baseUrl: 'https://api.test/v1',
      transport: mock.transport,
      retry: { attempts: 2, backoff: { delay: 1 } },
    });

    expect((await http.get('/users/1')).data).toEqual({ id: 1 });

    const charge = await http.post('/charges', {
      json: { amount: 1 },
      idempotent: true,
      headers: { 'idempotency-key': 'k1' },
    });

    expect(charge.data).toEqual({ got: 'k1' });
    expect(charge.attempts).toBe(2);
    expect(mock.requests.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      'GET /v1/users/1',
      'POST /v1/charges',
      'POST /v1/charges',
    ]);
    expect(await mock.requests[1]!.json()).toEqual({ amount: 1 });
    expect(mock.pending()).toEqual([]);
  });

  test('a request no route answers fails as a network error naming it', async () => {
    const http = new HttpClient({ transport: new MockTransport().transport });
    const error = await http
      .get('https://user:pw@api.test/x?token=secret')
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HttpNetworkError);
    expect((error as Error).message).toContain('no route for GET https://api.test/x');
    // Neither credentials nor the query reach the message.
    expect((error as Error).message).not.toMatch(/pw|secret/);
  });

  test('a Response reply answers every request with a fresh copy', async () => {
    const mock = new MockTransport().get('/x', Response.json({ ok: true }));
    const http = new HttpClient({ baseUrl: 'https://api.test', transport: mock.transport });

    expect((await http.get('/x')).data).toEqual({ ok: true });
    expect((await http.get('/x')).data).toEqual({ ok: true });
  });

  test('a delayed reply honors the timeout', async () => {
    const mock = new MockTransport().get('/slow', { json: {}, delay: 1000 });
    const http = new HttpClient({
      baseUrl: 'https://api.test',
      transport: mock.transport,
      timeout: 20,
    });
    const error = await http.get('/slow').catch((e: unknown) => e);

    expect((error as { code: string }).code).toBe('TIMEOUT');
  });
});
