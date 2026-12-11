import { ORIGIN, UPLOAD_BOUNDARY } from '../servers/features/shared';
import { cookiesOf, type Scenario } from './harness';

/** The multipart body run.ts writes: a `name` field and a 100 KiB `file`. */
export const UPLOAD_FILE = `${import.meta.dir}/../public/upload.multipart`;

const NO_EQUIVALENT = 'no first-party or official equivalent';
/** elysia-compress (community; Elysia has no official one) caches compressed bodies by content hash. */
const ELYSIA_COMPRESS =
  'no official plugin; elysia-compress caches each compressed body, so a fixed body is never recompressed';
/** Verified by the span check: the SDK starts, but no instrumentation patches anything. */
const OTEL_ON_BUN = {
  'nest:node-adapter @bun': 'OpenTelemetry auto-instrumentation makes no spans under Bun',
  'nest:fastify @bun': 'OpenTelemetry auto-instrumentation makes no spans under Bun',
  'nest:express @bun': 'OpenTelemetry auto-instrumentation makes no spans under Bun',
};
const bunavelAndNest = { hono: NO_EQUIVALENT, elysia: NO_EQUIVALENT };

/** Checks the response body is the 10 KB JSON (fetch decompresses it) and names its encoding. */
const encoded = (encoding: string) => (res: Response, text: string) => {
  if (res.headers.get('content-encoding') !== encoding)
    throw new Error(
      `content-encoding is ${res.headers.get('content-encoding')}, expected ${encoding}`,
    );

  if (text.length < 9000) throw new Error(`body is ${text.length} bytes, expected about 10 KB`);
};

/** Reads the exporter's span count after a few requests and the batch delay (5 s by default). */
const tracesRequests =
  (path: string, headers: Record<string, string> = {}) =>
  async (_res: Response, _text: string, base: string) => {
    const before = Number(await (await fetch(`${base}/debug/spans`)).text());

    for (let i = 0; i < 5; i++) await (await fetch(`${base}${path}`, { headers })).arrayBuffer();

    await Bun.sleep(5600);
    const after = Number(await (await fetch(`${base}/debug/spans`)).text());

    if (!(after - before >= 5)) throw new Error(`exported ${after - before} spans for 5 requests`);
  };

/** A Cookie header (and optionally a JSON field as a header) from one request to `path`. */
const fromServer = (path: string, tokenHeader?: string) => async (base: string) => {
  const res = await fetch(`${base}${path}`);
  const json = (await res.json()) as { token?: string };
  const cookie = cookiesOf(res);

  if (!cookie) throw new Error(`GET ${path} set no cookie`);

  return { cookie, ...(tokenHeader && json.token && { [tokenHeader]: json.token }) };
};

const gzip = { 'accept-encoding': 'gzip' };
const helmetHeaders = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'SAMEORIGIN',
  'referrer-policy': 'no-referrer',
};

/** HTTP features each framework ships (or documents a package for), one server process per group. */
export const featureScenarios: Scenario[] = [
  {
    name: 'GET 10 KB JSON (gzip)',
    method: 'GET',
    path: '/data',
    headers: gzip,
    expect: 200,
    group: 'compress',
    verify: encoded('gzip'),
    na: { elysia: ELYSIA_COMPRESS },
  },
  {
    name: 'GET 10 KB JSON (br)',
    method: 'GET',
    path: '/data',
    headers: { 'accept-encoding': 'br' },
    expect: 200,
    group: 'compress',
    verify: encoded('br'),
    na: { hono: 'hono/compress has gzip and deflate only', elysia: ELYSIA_COMPRESS },
  },
  {
    name: 'OPTIONS /cors (preflight)',
    method: 'OPTIONS',
    path: '/cors',
    headers: {
      origin: ORIGIN,
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type',
    },
    expect: [200, 204],
    group: 'cors',
    expectHeaders: {
      'access-control-allow-origin': ORIGIN,
      'access-control-allow-credentials': 'true',
    },
    present: ['access-control-allow-methods'],
    compare: { body: false },
  },
  {
    name: 'GET /cors (simple, Origin)',
    method: 'GET',
    path: '/cors',
    headers: { origin: ORIGIN },
    expect: 200,
    group: 'cors',
    expectHeaders: {
      'access-control-allow-origin': ORIGIN,
      'access-control-allow-credentials': 'true',
    },
  },
  {
    name: 'GET /users/:id (security headers)',
    method: 'GET',
    path: '/users/42',
    expect: 200,
    group: 'helmet',
    expectHeaders: helmetHeaders,
    present: ['content-security-policy', 'strict-transport-security'],
  },
  {
    name: 'POST /csrf (valid token)',
    method: 'POST',
    path: '/csrf',
    body: JSON.stringify({ sku: 'sku-1' }),
    headers: { 'sec-fetch-site': 'same-origin' },
    expect: 201,
    group: 'csrf',
    setup: fromServer('/csrf/token', 'x-csrf-token'),
    na: {
      hono: 'hono/csrf checks the origin only, no token',
      elysia: NO_EQUIVALENT,
    },
  },
  {
    name: 'GET /signed (read + set)',
    method: 'GET',
    path: '/signed',
    expect: 200,
    group: 'signed',
    setup: fromServer('/signed/issue'),
    compare: { cookie: false },
    verify: (res) => {
      if (!res.headers.getSetCookie().some((c) => c.startsWith('seen=')))
        throw new Error('no signed `seen` cookie set');
    },
  },
  {
    name: 'GET /session (read)',
    method: 'GET',
    path: '/session',
    expect: 200,
    group: 'session',
    setup: fromServer('/session/start'),
    compare: { cookie: false },
    na: bunavelAndNest,
  },
  {
    name: 'POST /session (write)',
    method: 'POST',
    path: '/session',
    expect: 201,
    group: 'session',
    setup: fromServer('/session/start'),
    compare: { cookie: false },
    na: bunavelAndNest,
  },
  {
    name: 'GET /v2/users/:id (URI version)',
    method: 'GET',
    path: '/v2/users/42',
    expect: 200,
    group: 'version-uri',
    na: bunavelAndNest,
  },
  {
    name: 'GET /users/:id (header version)',
    method: 'GET',
    path: '/users/42',
    headers: { 'x-api-version': '2' },
    expect: 200,
    group: 'version-header',
    na: bunavelAndNest,
  },
  {
    name: 'GET /api/users/:id (global prefix)',
    method: 'GET',
    path: '/api/users/42',
    expect: 200,
    group: 'prefix',
  },
  {
    name: 'POST /payments (no key)¹',
    method: 'POST',
    path: '/payments',
    body: JSON.stringify({ amount: 100 }),
    expect: 201,
    group: 'idempotency',
    perRequest: true,
    na: bunavelAndNest,
  },
  {
    name: 'POST /payments (fresh key)¹',
    method: 'POST',
    path: '/payments',
    body: JSON.stringify({ amount: 100 }),
    headers: { 'idempotency-key': '"{uuid}"' },
    expect: 201,
    group: 'idempotency',
    perRequest: true,
    na: bunavelAndNest,
    verify: async (_res, _text, base) => {
      // The same key again must be a replay, so the store really keeps each response.
      const init = {
        method: 'POST',
        body: '{"amount":100}',
        headers: { 'content-type': 'application/json', 'idempotency-key': '"replay-check"' },
      };

      await (await fetch(`${base}/payments`, init)).arrayBuffer();
      const again = await fetch(`${base}/payments`, init);

      await again.arrayBuffer();

      if (again.headers.get('idempotent-replayed') !== 'true')
        throw new Error('a repeated key was not replayed');
    },
  },
  {
    name: 'GET /sse (10 events)',
    method: 'GET',
    path: '/sse',
    expect: 200,
    group: 'sse',
    compare: { body: false },
    verify: (res, text) => {
      if (!res.headers.get('content-type')?.startsWith('text/event-stream'))
        throw new Error(`content-type is ${res.headers.get('content-type')}`);

      const events = text.split('\n').filter((l) => l.startsWith('data:'));

      if (events.length !== 10 || !events[9]!.includes('"i":9'))
        throw new Error(`expected 10 events, got ${events.length}: ${text.slice(0, 200)}`);
    },
  },
  {
    name: 'POST /upload (multipart 100 KB)',
    method: 'POST',
    path: '/upload',
    bodyFile: UPLOAD_FILE,
    headers: { 'content-type': `multipart/form-data; boundary=${UPLOAD_BOUNDARY}` },
    expect: 201,
    group: 'upload',
  },
  {
    name: 'GET /users/:id (access log)',
    method: 'GET',
    path: '/users/42',
    expect: 200,
    group: 'logger',
  },
  {
    name: 'GET /users/:id (tracing)',
    method: 'GET',
    path: '/users/42',
    expect: 200,
    group: 'tracing',
    na: OTEL_ON_BUN,
    verify: tracesRequests('/users/42'),
  },
  {
    name: 'GET 10 KB JSON (everything on)',
    method: 'GET',
    path: '/data',
    headers: { ...gzip, origin: ORIGIN },
    expect: 200,
    group: 'all',
    expectHeaders: { 'access-control-allow-origin': ORIGIN, ...helmetHeaders },
    present: ['content-security-policy'],
    na: { elysia: ELYSIA_COMPRESS, ...OTEL_ON_BUN },
    verify: async (res, text, base) => {
      encoded('gzip')(res, text);
      await tracesRequests('/data', { ...gzip, origin: ORIGIN })(res, text, base);
    },
  },
];
