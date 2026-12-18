// tracing.capture over the network: nothing by default (no request copied), listed headers
// only, credential headers always redacted, the attribute budget shared between request and
// response, and the onRequest/onResponse hooks an app attaches bodies with itself.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Bunavel, Module } from 'bunavel';
import { Telemetry, TelemetryModule, type SpanData } from 'bunavel/telemetry';
import {
  captured,
  cleanup,
  countClones,
  json,
  M,
  opened,
  seen,
  start,
} from './fixtures/telemetry-capture';
import { listenLocal } from './fixtures/listen';

afterEach(cleanup);

describe('off by default', () => {
  test('no headers on spans, no request copied', async () => {
    const { base, span } = await start(undefined);
    const clones = await countClones(async () => {
      await (await fetch(`${base}/echo`, json({ a: 1 }, { 'x-tenant': 'acme' }))).text();
    });

    expect(clones).toBe(0);
    expect(captured(await span('POST /echo'))).toEqual([]);
    expect(seen).toEqual([{ a: 1 }]);
  });

  test('header capture copies no request and reads no body', async () => {
    const { base, span } = await start({ headers: { request: ['x-tenant'] } });
    const clones = await countClones(async () => {
      await (await fetch(`${base}/echo`, json({ password: 'x' }, { 'x-tenant': 'acme' }))).text();
    });

    expect(clones).toBe(0);
    const s = await span('POST /echo');

    expect(s.attributes['http.request.header.x-tenant']).toEqual(['acme']);
    expect(Object.keys(s.attributes).some((k) => k.includes('body'))).toBe(false);
  });
});

describe('header allowlists', () => {
  test('only listed headers, lowercased, as string arrays; unsent ones left out', async () => {
    const { base, span } = await start({
      headers: { request: ['X-Tenant', 'x-missing'], response: ['Content-Type', 'x-trace-hint'] },
    });

    await (
      await fetch(`${base}/cookie`, { headers: { 'x-tenant': 'acme', 'x-other': 'no' } })
    ).text();
    const s = await span('GET /cookie');

    expect(captured(s).sort()).toEqual([
      'http.request.header.x-tenant',
      'http.response.header.content-type',
      'http.response.header.x-trace-hint',
    ]);
    expect(s.attributes['http.response.header.content-type']).toEqual(['application/json']);
  });

  test('credential headers are [redacted] even when listed', async () => {
    const { base, span } = await start({
      headers: {
        request: ['authorization', 'cookie', 'x-api-key', 'sec-websocket-protocol', 'x-auth-token'],
        response: ['set-cookie'],
      },
    });

    await (
      await fetch(`${base}/cookie`, {
        headers: {
          authorization: 'Bearer abc.def',
          cookie: 'sid=1',
          'x-api-key': 'k',
          'sec-websocket-protocol': 'token.abc',
          'x-auth-token': 't',
        },
      })
    ).text();
    const a = (await span('GET /cookie')).attributes;

    for (const n of [
      'authorization',
      'cookie',
      'x-api-key',
      'sec-websocket-protocol',
      'x-auth-token',
    ])
      expect(a[`http.request.header.${n}`]).toEqual(['[redacted]']);

    expect(a['http.response.header.set-cookie']).toEqual(['[redacted]', '[redacted]']);
  });

  test('values lose credential-shaped text and are cut', async () => {
    const { base, span } = await start({ headers: { request: ['referer', 'x-long'] } });

    await fetch(`${base}/fast`, {
      headers: {
        referer: 'https://admin:hunter2@example.com/cb?access_token=secret123&x=1',
        'x-long': 'y'.repeat(5000),
      },
    });
    const a = (await span('GET /fast')).attributes;

    expect(String(a['http.request.header.referer'])).not.toMatch(/hunter2|secret123/);
    expect(String(a['http.request.header.x-long']).length).toBeLessThanOrEqual(1025);
  });

  test('a streamed response: its headers captured, its body untouched', async () => {
    const { base, span } = await start({ headers: { response: ['content-type'] } });

    expect(await (await fetch(`${base}/stream`)).text()).toBe('chunk1;chunk2;chunk3;');
    expect((await span('GET /stream')).attributes['http.response.header.content-type']).toEqual([
      'text/plain',
    ]);
  });

  test('many request headers leave room for response headers', async () => {
    const request = Array.from({ length: 150 }, (_, i) => `x-h${i}`);
    const { base, span } = await start({ headers: { request, response: ['content-type'] } });

    await fetch(`${base}/echo`, json({ a: 1 }, Object.fromEntries(request.map((n) => [n, 'v']))));
    const s = await span('POST /echo');

    expect(s.attributes['http.response.header.content-type']).toBeDefined();
    expect(Object.keys(s.attributes).length).toBeLessThanOrEqual(128);
  });
});

describe('hooks', () => {
  test('onRequest copies the body, onResponse attaches it to failed requests', async () => {
    const statuses: Array<number | undefined> = [];
    const { base, span } = await start({
      onRequest: ({ request }) => (request.method === 'POST' ? request.clone().text() : undefined),
      onResponse: async ({ status, span: s, started, durationMs, error }) => {
        statuses.push(status);

        if (status === undefined || status < 500 || typeof started !== 'object') return;

        const body = JSON.parse(await (started as Promise<string>)) as Record<string, unknown>;

        delete body.password;
        s.setAttribute('app.request.body', JSON.stringify(body));
        s.setAttribute('app.duration_known', durationMs >= 0);
        s.setAttribute('app.error', error instanceof Error ? error.message : 'none');
      },
    });

    await fetch(`${base}/echo`, json({ a: 1 }));
    await fetch(`${base}/boom`, json({ a: 2, password: 'hunter2' }));
    // The handler read its body as usual.
    expect(seen).toEqual([{ a: 1 }, { a: 2, password: 'hunter2' }]);
    const boom = (await span('POST /boom')).attributes;

    expect(boom['app.request.body']).toBe('{"a":2}');
    expect(boom['app.error']).toBe('exploded');
    expect(boom['app.duration_known']).toBe(true);
    expect((await span('POST /echo')).attributes['app.request.body']).toBeUndefined();
    expect(statuses.sort()).toEqual([200, 500]);
  });

  test('a hook that throws: reported once, the request and its span unharmed', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    const { base, span } = await start({
      onRequest: () => {
        throw new Error('hook bug');
      },
      onResponse: () => {
        throw new Error('hook bug');
      },
    });

    try {
      expect((await fetch(`${base}/fast`)).status).toBe(200);
      expect((await fetch(`${base}/fast`)).status).toBe(200);
      expect((await span('GET /fast')).name).toBe('GET /fast');
      expect(
        warn.mock.calls.filter((c) => String(c[0]).includes('capture hook')).length,
      ).toBeLessThanOrEqual(1);
    } finally {
      warn.mockRestore();
    }
  });

  test('a hook that hangs: the span ends after the hook timeout', async () => {
    const { base, span } = await start({ onResponse: () => new Promise(() => {}) });

    await (await fetch(`${base}/fast`)).text();
    const started = performance.now();

    expect((await span('GET /fast')).name).toBe('GET /fast');
    expect(performance.now() - started).toBeLessThan(3000);
  });
});

describe('a hung hook never costs the spans that had ended', () => {
  test('forceFlush(t) exports them within t', async () => {
    const exported: SpanData[] = [];
    // A collector that takes a moment per batch.
    const exporter = {
      export: async (spans: readonly SpanData[]) => {
        await Bun.sleep(20);
        exported.push(...spans);

        return { ok: true as const };
      },
    };

    @Module({
      imports: [
        TelemetryModule.forRoot({
          tracing: {
            exporter,
            capture: {
              onResponse: ({ request }) =>
                new URL(request.url).pathname === '/stream' ? new Promise(() => {}) : undefined,
            },
          },
          metrics: false,
        }),
        M,
      ],
    })
    class App {}
    const app = await Bunavel.create(App);

    opened.push(app);
    const server = await listenLocal(app);
    const base = `http://127.0.0.1:${server.port}`;

    for (let i = 0; i < 20; i++) await (await fetch(`${base}/fast`)).text();

    await (await fetch(`${base}/stream`)).text();
    const telemetry = app.get(Telemetry);
    const started = performance.now();

    await telemetry.forceFlush(400);
    expect(performance.now() - started).toBeLessThan(800);
    expect(exported.filter((s) => s.name === 'GET /fast')).toHaveLength(20);
    expect(telemetry.stats.failed).toBe(0);
    // Shutdown can't wait for the hung hook: its span is lost, and counted.
    await telemetry.shutdown(200);
    expect(telemetry.stats.dropped).toBe(1);
  });
});
