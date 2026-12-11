import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Bunavel,
  Controller,
  cspNonce,
  ForbiddenException,
  Get,
  Module,
  securityHeaders,
  type Application,
  type Ctx,
  type SecurityHeadersOptions,
} from 'bunavel';
import { jsCalls } from './fixtures/static-files';
import { listenLocal } from './fixtures/listen';

@Controller('/p')
class Pages {
  @Get('/json')
  json() {
    return { ok: true };
  }
  @Get('/html')
  html(ctx: Ctx<'/html'>) {
    const nonce = cspNonce(ctx);

    ctx.header('content-type', 'text/html');

    return `<script nonce="${nonce}">1</script>`;
  }
  @Get('/own')
  own(ctx: Ctx<'/own'>) {
    ctx.header('x-frame-options', 'DENY');
    ctx.header('content-security-policy', "default-src 'none'");

    return 'own';
  }
  @Get('/powered')
  powered() {
    return new Response('x', { headers: { 'x-powered-by': 'Express' } });
  }
  @Get('/fetched')
  async fetched() {
    const res = await fetch('data:text/plain,hello');

    return res;
  }
}

async function app(options?: SecurityHeadersOptions, setup?: (a: Application) => void) {
  @Module({ controllers: [Pages] })
  class M {}
  const a = await Bunavel.create(M);

  setup?.(a);

  return a.useSecurityHeaders(options);
}

const DEFAULT_CSP =
  "default-src 'self'; base-uri 'self'; font-src 'self' https: data:; form-action 'self'; " +
  "frame-ancestors 'self'; img-src 'self' data:; object-src 'none'; script-src 'self'; " +
  "script-src-attr 'none'; style-src 'self' https: 'unsafe-inline'; upgrade-insecure-requests";

describe('securityHeaders()', () => {
  test('the defaults', async () => {
    const a = await app();
    const res = await a.handle('/p/json');
    const h = Object.fromEntries(res.headers);

    expect(h).toMatchObject({
      'content-security-policy': DEFAULT_CSP,
      'strict-transport-security': 'max-age=31536000; includeSubDomains',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'SAMEORIGIN',
      'referrer-policy': 'no-referrer',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-resource-policy': 'same-origin',
      'origin-agent-cluster': '?1',
      'x-dns-prefetch-control': 'off',
      'x-download-options': 'noopen',
      'x-permitted-cross-domain-policies': 'none',
      'x-xss-protection': '0',
    });
    expect(h['cross-origin-embedder-policy']).toBeUndefined();
    // 404s and errors too.
    expect((await a.handle('/nope')).headers.get('x-content-type-options')).toBe('nosniff');
  });

  test('each header can be turned off or set', async () => {
    const a = await app({
      contentSecurityPolicy: {
        directives: {
          scriptSrc: ["'self'", 'https://cdn.example.com'],
          upgradeInsecureRequests: false,
        },
        reportOnly: true,
      },
      strictTransportSecurity: { maxAge: 60, includeSubDomains: false, preload: true },
      xFrameOptions: 'DENY',
      referrerPolicy: ['no-referrer', 'strict-origin-when-cross-origin'],
      crossOriginEmbedderPolicy: 'require-corp',
      crossOriginResourcePolicy: 'cross-origin',
      xContentTypeOptions: false,
      originAgentCluster: false,
      xDnsPrefetchControl: 'on',
      xDownloadOptions: false,
      xPermittedCrossDomainPolicies: false,
      xXssProtection: false,
      crossOriginOpenerPolicy: false,
    });
    const h = Object.fromEntries((await a.handle('/p/json')).headers);

    expect(h['content-security-policy']).toBeUndefined();
    const csp = h['content-security-policy-report-only']!;

    expect(csp).toContain("script-src 'self' https://cdn.example.com");
    expect(csp).toContain("frame-ancestors 'none'"); // follows X-Frame-Options: DENY
    expect(csp).not.toContain('upgrade-insecure-requests');
    expect(h['strict-transport-security']).toBe('max-age=60; preload');
    expect(h['x-frame-options']).toBe('DENY');
    expect(h['referrer-policy']).toBe('no-referrer,strict-origin-when-cross-origin');
    expect(h['cross-origin-embedder-policy']).toBe('require-corp');
    expect(h['cross-origin-resource-policy']).toBe('cross-origin');
    expect(h['x-dns-prefetch-control']).toBe('on');

    for (const off of [
      'x-content-type-options',
      'origin-agent-cluster',
      'x-download-options',
      'x-permitted-cross-domain-policies',
      'x-xss-protection',
      'cross-origin-opener-policy',
    ])
      expect(h[off]).toBeUndefined();

    const none = await app({
      contentSecurityPolicy: { useDefaults: false, directives: { 'default-src': "'none'" } },
    });

    expect((await none.handle('/p/json')).headers.get('content-security-policy')).toBe(
      "default-src 'none'",
    );
  });

  test('a nonce asked for by the handler is added to script-src and style-src', async () => {
    const a = await app();
    const res = await a.handle('/p/html');
    const body = await res.text();
    const nonce = /nonce="([^"]+)"/.exec(body)![1]!;
    const csp = res.headers.get('content-security-policy')!;

    expect(csp).toContain(`script-src 'self' 'nonce-${nonce}'`);
    expect(csp).toContain(`style-src 'self' https: 'unsafe-inline' 'nonce-${nonce}'`);
    // Each request its own; requests that don't ask keep the fixed policy.
    const again = await (await a.handle('/p/html')).text();

    expect(again).not.toContain(nonce);
    expect((await a.handle('/p/json')).headers.get('content-security-policy')).toBe(DEFAULT_CSP);
    // A directive left out starts from default-src.
    const bare = await app({
      contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: "'self'" } },
    });
    const b = (await bare.handle('/p/html')).headers.get('content-security-policy')!;

    expect(b).toMatch(
      /^default-src 'self'; script-src 'self' 'nonce-[^']+'; style-src 'self' 'nonce-/,
    );
  });

  test("a route's own header wins; X-Powered-By is removed; immutable headers are copied", async () => {
    const a = await app();
    const own = await a.handle('/p/own');

    expect(own.headers.get('x-frame-options')).toBe('DENY');
    expect(own.headers.get('content-security-policy')).toBe("default-src 'none'");
    expect(own.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await a.handle('/p/powered')).headers.get('x-powered-by')).toBeNull();
    const fetched = await a.handle('/p/fetched');

    expect(await fetched.text()).toBe('hello');
    expect(fetched.headers.get('x-content-type-options')).toBe('nosniff');
  });

  test('camelCase nonceDirectives work like kebab-case ones', async () => {
    const a = await app({ contentSecurityPolicy: { nonceDirectives: ['scriptSrc'] } });
    const csp = (await a.handle('/p/html')).headers.get('content-security-policy')!;

    expect(csp).toMatch(/script-src 'self' 'nonce-[^']+'/);
    expect(csp).toContain("style-src 'self' https: 'unsafe-inline';");
  });

  test('errors from middleware registered before or after still get the headers', async () => {
    for (const first of [true, false]) {
      @Module({ controllers: [Pages] })
      class M {}
      const a = await Bunavel.create(M);

      const refuse = () => {
        throw new ForbiddenException('nope');
      };

      if (first) a.use(refuse);

      a.useSecurityHeaders();

      if (!first) a.use(refuse);

      const res = await a.handle('/p/json');

      expect(res.status).toBe(403);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('content-security-policy')).toBe(DEFAULT_CSP);
    }
  });

  test('bad options fail at boot', () => {
    expect(() => securityHeaders({ xFrameOptions: 'ALLOW' as 'DENY' })).toThrow(
      'xFrameOptions must be one of',
    );
    expect(() => securityHeaders({ referrerPolicy: 'nope' })).toThrow(
      'referrerPolicy must be one of',
    );
    expect(() => securityHeaders({ strictTransportSecurity: { maxAge: 1.5 } })).toThrow('maxAge');
    expect(() =>
      securityHeaders({ contentSecurityPolicy: { directives: { scriptSrc: "'self'; evil" } } }),
    ).toThrow("can't contain");
    expect(() =>
      securityHeaders({ contentSecurityPolicy: { directives: { 'bad name!': "'self'" } } }),
    ).toThrow('bad CSP directive');
  });
});

describe('security headers on a real server', () => {
  const base = mkdtempSync(join(tmpdir(), 'bunavel-sechead-'));

  afterAll(() => rmSync(base, { recursive: true, force: true }));
  const pub = join(base, 'public');

  mkdirSync(pub);
  writeFileSync(join(pub, 'index.html'), '<h1>hi</h1>');

  test('native static files carry the headers, without running JavaScript', async () => {
    const a = await app(undefined, (x) => x.useStaticAssets(pub, { prefix: '/static' }));
    const server = await listenLocal(a);

    try {
      let res: Response | undefined;
      const calls = await jsCalls(
        async () => void (res = await fetch(new URL('/static/index.html', server.url))),
      );

      expect(calls).toBe(0);
      expect(await res!.text()).toBe('<h1>hi</h1>');
      expect(res!.headers.get('content-security-policy')).toBe(DEFAULT_CSP);
      expect(res!.headers.get('x-frame-options')).toBe('SAMEORIGIN');
      expect(res!.headers.get('etag')).toMatch(/^W\//);
      const api = await fetch(new URL('/p/json', server.url));

      expect(api.headers.get('strict-transport-security')).toContain('max-age=');
    } finally {
      await a.close();
    }
  });

  test('another app.use() middleware still keeps static files in JavaScript, with the headers', async () => {
    const a = await app(undefined, (x) => {
      x.useStaticAssets(pub, { prefix: '/static' });
      x.use((_ctx, next) => next());
    });
    const server = await listenLocal(a);

    try {
      let res: Response | undefined;
      const calls = await jsCalls(
        async () => void (res = await fetch(new URL('/static/index.html', server.url))),
      );

      expect(calls).toBeGreaterThan(0);
      expect(res!.headers.get('x-content-type-options')).toBe('nosniff');
    } finally {
      await a.close();
    }
  });
});
