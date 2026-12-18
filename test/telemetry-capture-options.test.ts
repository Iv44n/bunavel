// tracing.capture's options and parts on their own: validation, defaults, the header budget,
// and deferred span ends that fail or hang.
import { describe, expect, spyOn, test } from 'bun:test';
import { SpanKind } from '../packages/telemetry/src/interfaces/span-data.interface';
import { DEFAULT_SPAN_LIMITS } from '../packages/telemetry/src/telemetry.constants';
import { HttpCapture } from '../packages/telemetry/src/trace/http-capture';
import { alwaysOn } from '../packages/telemetry/src/trace/samplers';
import { Tracer } from '../packages/telemetry/src/trace/tracer';
import { budgetHeaders } from '../packages/telemetry/src/utils/capture-headers';
import { captureOf } from '../packages/telemetry/src/utils/resolve-capture';
import { resolveOptions } from '../packages/telemetry/src/utils/resolve-options';

describe('options', () => {
  test('off unless something is listed or hooked', () => {
    expect(captureOf(undefined)).toBeUndefined();
    expect(captureOf(false)).toBeUndefined();
    expect(captureOf({})).toBeUndefined();
    expect(captureOf({ headers: {} })).toBeUndefined();
    expect(captureOf({ headers: { request: ['X-Tenant', 'x-tenant'] } })).toMatchObject({
      requestHeaders: ['x-tenant'],
      responseHeaders: [],
    });
    expect(captureOf({ onResponse: () => {} })).toBeDefined();
  });

  test('bad shapes refused', () => {
    expect(() => captureOf({ headerz: {} } as never)).toThrow("no option 'headerz'");
    expect(() => captureOf({ headers: ['x'] as never })).toThrow('headers must be');
    expect(() => captureOf({ headers: { include: ['x'] } as never })).toThrow(
      "headers has no option 'include'",
    );
    expect(() => captureOf({ headers: { request: 'x' as never } })).toThrow('headers.request');
    expect(() => captureOf({ headers: { response: [''] } })).toThrow('non-empty strings');
    expect(() => captureOf({ headers: { request: [1 as never] } })).toThrow('non-empty strings');
    expect(() => captureOf({ onResponse: 'x' as never })).toThrow('onResponse must be a function');
    expect(() => captureOf('always' as never)).toThrow('must be options or false');
  });

  test('header names must be RFC 9110 tokens', () => {
    for (const bad of ['x tenant', 'Content-Type:', 'x,y', 'naïve', ' x-tenant', 'x-tenant '])
      expect(() => captureOf({ headers: { request: [bad] } })).toThrow(
        `headers.request: '${bad}' is not a header name`,
      );

    expect(captureOf({ headers: { response: ["x-a!#$%&'*+.^_`|~1"] } })).toBeDefined();
  });

  test('secret header names decided at boot', () => {
    const names = [
      'x-apikey',
      'x-csrftoken',
      'x-authtoken',
      'x-accesstoken',
      'x-sessiontoken',
      'x-refresh-token',
      'x-client-secret',
      'x-amzn-oidc-accesstoken',
      'authorization',
      'sec-websocket-protocol',
      'X-SecretKey',
      'x-secretkey',
      'X-AccessKey',
      'x-accesskey',
      'X-PrivateKey',
      'X-SessionKey',
      'X-SigningKey',
      'X-AuthKey',
      'X-ClientKey',
      'X-UserPass',
      'X-AuthCookie',
      'X-UserSession',
      'X-MyCredentials',
      'x-hub-signature',
    ];
    const plain = [
      'x-tenant',
      'content-type',
      'x-request-id',
      'Idempotency-Key',
      'Sec-WebSocket-Key',
      'x-forwarded-for',
      'cache-control',
    ];
    const o = captureOf({ headers: { request: [...names, ...plain] } })!;
    const expected = [...new Set(names.map((n) => n.toLowerCase()))].sort();

    expect([...o.secretHeaders].sort()).toEqual(expected);
  });

  test('instrument.http off: no capture', () => {
    const resolved = resolveOptions({
      tracing: {
        exporter: false,
        capture: { headers: { request: ['x'] } },
        instrument: { http: false },
      },
    });

    expect(resolved.tracing!.capture).toBeUndefined();
  });
});

describe('budgetHeaders()', () => {
  const many = (n: number, p: string) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`${p}${i}`, ['v']]));

  test('half each, unused room to the other side', () => {
    expect(Object.keys(budgetHeaders(many(100, 'q'), many(5, 's'), 40))).toHaveLength(40);
    expect(Object.keys(budgetHeaders(many(100, 'q'), many(5, 's'), 40))).toContain('s4');
    expect(Object.keys(budgetHeaders(many(3, 'q'), many(100, 's'), 40))).toHaveLength(40);
    expect(budgetHeaders(many(3, 'q'), many(3, 's'), -5)).toEqual({});
  });
});

describe('deferred span ends', () => {
  const tracer = () => new Tracer(alwaysOn, DEFAULT_SPAN_LIMITS, undefined);

  test('a rejected wait and a throwing end are swallowed: nothing unhandled', async () => {
    const t = tracer();
    const span = t.startSpan('s', SpanKind.SERVER, undefined);
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => void unhandled.push(e);

    process.on('unhandledRejection', onUnhandled);
    t.defer(Promise.reject(new Error('hook failed')), span, () => {
      throw new Error('sink failed');
    });
    expect(t.deferred).toBe(1);
    await Bun.sleep(5);
    process.off('unhandledRejection', onUnhandled);
    expect(unhandled).toEqual([]);
    expect(t.deferred).toBe(0);
  });

  test('a span the hook ended itself no longer counts as deferred', () => {
    const t = tracer();
    const span = t.startSpan('s', SpanKind.SERVER, undefined);

    t.defer(new Promise(() => {}), span, () => span.end());
    expect(t.deferred).toBe(1);
    span.end();
    expect(t.deferred).toBe(0);
  });
});

describe('HttpCapture.finish()', () => {
  const tracer = new Tracer(alwaysOn, DEFAULT_SPAN_LIMITS, undefined);
  const callOf = (request: Request) =>
    ({ request, durationNs: 0, error: undefined, run: <R>(fn: () => R) => fn() }) as never;
  const newSpan = () => tracer.startSpan('s', SpanKind.SERVER, undefined);

  test('a header capture that fails still runs onResponse', () => {
    let ran = false;
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    const capture = new HttpCapture(
      captureOf({
        headers: { request: ['x-a'] },
        onResponse: () => {
          ran = true;
        },
      })!,
    );
    const request = new Request('http://x/');

    Object.defineProperty(request, 'headers', {
      get() {
        throw new Error('no headers');
      },
    });

    try {
      capture.finish(callOf(request), { status: 200 }, newSpan());
      expect(ran).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  test('a lazy thenable from onRequest is passed on, never started', () => {
    let thenCalled = false;
    let got: unknown;
    const lazy = {
      // oxlint-disable-next-line unicorn/no-thenable -- a lazy thenable's shape, on purpose
      then() {
        thenCalled = true;
      },
    };
    const capture = new HttpCapture(
      captureOf({
        onRequest: () => lazy,
        onResponse: ({ started }) => {
          got = started;
        },
      })!,
    );
    const call = callOf(new Request('http://x/'));
    const span = newSpan();

    capture.start(call, span);
    capture.finish(call, { status: 200 }, span);
    expect(got).toBe(lazy);
    expect(thenCalled).toBe(false);
  });

  test('many listed headers leave room for the hook, and count as dropped', () => {
    const names = Array.from({ length: 200 }, (_, i) => `x-h${i}`);
    const span = newSpan();
    const capture = new HttpCapture(
      captureOf({
        headers: { request: names },
        onResponse: ({ span: s }) => {
          for (let i = 0; i < 16; i++) s.setAttribute(`app.a${i}`, i);
        },
      })!,
    );

    capture.finish(
      callOf(new Request('http://x/', { headers: names.map((n) => [n, 'v']) })),
      { status: 200 },
      span,
    );
    const keys = Object.keys(span.attributes);

    expect(keys.filter((k) => k.startsWith('app.a'))).toHaveLength(16);
    expect(keys.length).toBeLessThanOrEqual(DEFAULT_SPAN_LIMITS.attributeCount);
    expect(span.droppedAttributes).toBeGreaterThanOrEqual(200 - 64);
  });
});
