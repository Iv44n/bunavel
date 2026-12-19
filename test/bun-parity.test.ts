// Behaviour pinned to Bun's documented semantics (https://bun.com/docs), from the docs audit.
import { describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, type Ctx } from 'bunavel';
import { Redis, RedisConnectionManager, RedisModule } from 'bunavel/redis';
import { Cron, ScheduleModule } from 'bunavel/schedule';
import { WebSocketGateway } from 'bunavel/ws';
import { listenLocal } from './fixtures/listen';

@Controller('/u')
class U {
  @Get('/:id')
  show(ctx: Ctx<'/:id'>) {
    return { id: ctx.params.id };
  }

  @Get('/sse/stream')
  stream(ctx: Ctx<'/sse/stream'>) {
    // The documented way to keep one long request open past idleTimeout.
    ctx.server.timeout(ctx.req, 0);

    return 'streaming';
  }
}

@WebSocketGateway('/ws-same', { origin: 'same-origin' })
class SameOrigin {}
@WebSocketGateway('/ws-default')
class DefaultOrigin {}
@WebSocketGateway('/ws-list', { origin: ['https://App.Example.com:443'] })
class Listed {}
@WebSocketGateway('/ws-fn', { origin: (origin) => origin.endsWith('.example.com') })
class ByFunction {}
@WebSocketGateway('/ws-async', { origin: (async () => true) as unknown as () => boolean })
class AsyncFunction {}

@Module({
  controllers: [U],
  providers: [SameOrigin, DefaultOrigin, Listed, ByFunction, AsyncFunction],
})
class AppModule {}

describe('HTTP server', () => {
  test('listen() leaves reusePort off unless asked', async () => {
    const app = await Bunavel.create(AppModule);
    const server = await app.listen({ port: 0 });

    try {
      // Without reusePort a second bind on the same port fails, even on macOS.
      expect(() => Bun.serve({ port: server.port, fetch: () => new Response('') })).toThrow();
    } finally {
      await app.close();
    }
  });

  test('listen() without a port uses $PORT, like Bun.serve', async () => {
    // Bun reads $PORT at process start, so this runs in a child process.
    const script = `
      import { Bunavel, Module } from 'bunavel';
      @Module({}) class M {}
      const app = await Bunavel.create(M);
      const server = await app.listen();
      console.log(server.port);
      await app.close();
    `;
    // PORT=0 asks for any free port; an ignored $PORT would bind 3000 instead.
    const env: Record<string, string | undefined> = { ...process.env, PORT: '0' };

    delete env.BUN_PORT;
    delete env.NODE_PORT;
    const child = Bun.spawn([process.execPath, '-e', script], {
      env,
      cwd: import.meta.dir,
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 10_000,
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text().then((t) => t.trim()),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const port = Number(out);

    // stderr is included so a failure shows why; warnings alone don't fail the test.
    expect({ code, ok: port > 0 && port !== 3000, err }).toMatchObject({ code: 0, ok: true });
  });

  test('invalid percent-encoding in params decodes like Bun.serve (a stray % is kept)', async () => {
    const served = await Bunavel.create(AppModule);
    const server = await listenLocal(served);
    const inProcess = await Bunavel.create(AppModule);

    try {
      for (const id of [
        '%ff',
        'a%e2%82',
        '%zz',
        'caf%C3%A9',
        '%F0%9F%98%80x',
        '%e2%82%',
        '%c3',
        '%ff%fe',
        'a%2',
        '%%41',
        '%e2%zz',
        'x%g1y',
        '%C3%28',
        '%C0%AF',
        '%E0%80',
        '%ED%A0%80%ED%B0%80',
        '%F4%90%80%80',
        '%F5%80%80%80',
        '%EF%BB%BFabc%ff',
        '%',
        'a%',
        '%%',
        '%zz%41',
        '%41%zz',
        '%c3%zz',
      ]) {
        const path = `/u/${id}`;
        const real = (await (await fetch(new URL(path, server.url))).json()) as { id: string };
        const mine = (await (await inProcess.handle(path)).json()) as { id: string };

        expect({ path, ...mine }).toEqual({ path, ...real });
      }
    } finally {
      await served.close();
    }
  });

  test('ctx.server.timeout() works under app.handle() (no-op)', async () => {
    const app = await Bunavel.create(AppModule);
    const res = await app.handle('/u/sse/stream');

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('streaming');
  });
});

describe('WebSocket Origin policy', () => {
  const upgrade = (
    app: Awaited<ReturnType<typeof Bunavel.create>>,
    path: string,
    headers: Record<string, string>,
  ) => app.handle(new Request(`http://api.example.com${path}`, { headers })).then((r) => r.status);

  // 426 = passed the checks (app.handle can't upgrade); 403 = rejected before upgrading.
  test("'same-origin' compares scheme, host and port", async () => {
    const app = await Bunavel.create(AppModule);

    expect(await upgrade(app, '/ws-same', { origin: 'https://evil.example' })).toBe(403);
    expect(await upgrade(app, '/ws-same', { origin: 'http://api.example.com' })).toBe(426);
    expect(await upgrade(app, '/ws-same', { origin: 'http://API.example.com:80' })).toBe(426);
    expect(await upgrade(app, '/ws-same', { origin: 'https://api.example.com' })).toBe(403); // scheme differs
    expect(await upgrade(app, '/ws-same', { origin: 'http://api.example.com:8080' })).toBe(403);
    expect(await upgrade(app, '/ws-same', { origin: 'null' })).toBe(403);
    expect(await upgrade(app, '/ws-same', {})).toBe(426); // non-browser client: no Origin
  });

  test("'same-origin' uses Bun's normalized request URL on a live server", async () => {
    const app = await Bunavel.create(AppModule);
    const server = await listenLocal(app);

    try {
      const at = (origin: string, host: string) =>
        fetch(new URL('/ws-same', server.url), { headers: { origin, host } }).then((r) => r.status);

      expect(await at('http://example.com', 'Example.COM:80')).toBe(426); // passed the origin check; not a real handshake
      expect(await at('https://evil.example', 'example.com')).toBe(403);

      // A Host that doesn't parse as a URL is denied, not a 500.
      for (const host of ['a.com:99999', '[::1', 'a b', 'user@a.com'])
        expect(await at('http://a.com', host)).toBe(403);
    } finally {
      await app.close();
    }
  });

  test("the default ('same-host') matches Origin's host to the Host header, any scheme", async () => {
    const app = await Bunavel.create(AppModule);
    const server = await listenLocal(app);

    try {
      const at = (headers: Record<string, string>) =>
        fetch(new URL('/ws-default', server.url), { headers }).then((r) => r.status);

      expect(await at({ origin: 'http://app.example.com', host: 'app.example.com' })).toBe(426);
      // Behind a proxy terminating TLS: https origin, plain-HTTP request with the same Host.
      expect(await at({ origin: 'https://app.example.com', host: 'App.Example.com:443' })).toBe(
        426,
      );
      expect(
        await at({ origin: 'http://app.example.com:8080', host: 'app.example.com:8080' }),
      ).toBe(426);
      expect(await at({ origin: 'https://evil.example', host: 'app.example.com' })).toBe(403);
      expect(await at({ origin: 'https://app.example.com.evil', host: 'app.example.com' })).toBe(
        403,
      );
      expect(await at({ origin: 'http://app.example.com:8080', host: 'app.example.com' })).toBe(
        403,
      );
      expect(await at({ origin: 'null', host: 'app.example.com' })).toBe(403);
      // Ports compare by effective value: plain HTTP on 443, and a default-port mismatch.
      expect(await at({ origin: 'http://app.example.com:443', host: 'app.example.com:443' })).toBe(
        426,
      );
      expect(await at({ origin: 'http://app.example.com', host: 'app.example.com:443' })).toBe(403);
      expect(await at({ origin: 'http://app.example.com', host: 'x@app.example.com' })).toBe(403);
      expect(await at({ host: 'app.example.com' })).toBe(426); // non-browser client: no Origin
    } finally {
      await app.close();
    }
  });

  test("'same-host' uses the URL's host for in-process requests without a Host header", async () => {
    const app = await Bunavel.create(AppModule);

    expect(await upgrade(app, '/ws-default', { origin: 'http://api.example.com' })).toBe(426);
    expect(await upgrade(app, '/ws-default', { origin: 'http://evil.example' })).toBe(403);
  });

  test('an allowlist matches normalized origins exactly', async () => {
    const app = await Bunavel.create(AppModule);

    expect(await upgrade(app, '/ws-list', { origin: 'https://app.example.com' })).toBe(426);
    expect(await upgrade(app, '/ws-list', { origin: 'https://APP.example.com' })).toBe(426);
    expect(await upgrade(app, '/ws-list', { origin: 'https://app.example.com.evil' })).toBe(403);
    expect(await upgrade(app, '/ws-list', { origin: 'http://app.example.com' })).toBe(403);
    expect(await upgrade(app, '/ws-list', { origin: 'null' })).toBe(403); // sandboxed iframe
    expect(await upgrade(app, '/ws-list', { origin: 'garbage' })).toBe(403);
  });

  test('a function policy allows only on true; a thenable result denies', async () => {
    const app = await Bunavel.create(AppModule);

    expect(await upgrade(app, '/ws-fn', { origin: 'https://app.example.com' })).toBe(426);
    expect(await upgrade(app, '/ws-fn', { origin: 'https://evil.example' })).toBe(403);
    expect(await upgrade(app, '/ws-async', { origin: 'https://app.example.com' })).toBe(403);
  });

  test('an allowlist changed after decoration is re-validated at boot', async () => {
    const origins = ['https://app.example.com'];

    @WebSocketGateway('/ws-late', { origin: origins })
    class Late {}
    origins.push('app.example.com'); // no scheme: would parse to nothing
    @Module({ providers: [Late] })
    class M {}
    const app = await Bunavel.create(M);

    await expect(app.handle('/ws-late')).rejects.toThrow(/exact http\(s\) origin/);
  });

  test('an invalid origin option fails at decoration time', () => {
    expect(() => WebSocketGateway('/x', { origin: 'https://app.example.com' as never })).toThrow(
      /origin must be/,
    );

    for (const entry of [
      'not a url',
      'app.example.com',
      'wss://app.example.com',
      'https://*.example.com',
      'capacitor://localhost',
      'https://a.com,https://b.com',
      'https://app.example.com/*',
      'https://u@app.example.com',
    ]) {
      expect(() => WebSocketGateway('/x', { origin: [entry] })).toThrow(/exact http\(s\) origin/);
    }
  });
});

describe('Schedule', () => {
  test('a cron expression that never fires fails boot', async () => {
    class Jobs {
      @Cron('* * * * *')
      everyMinute() {}
      @Cron('0 0 30 2 *') // February 30th: parse() returns null instead of throwing
      never() {}
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [Jobs] })
    class M {}
    const app = await Bunavel.create(M);

    await expect(app.init()).rejects.toThrow(/never fires/);
    await app.close().catch(() => {});
  });
});

describe('Redis', () => {
  const fakeClient = (ping: () => Promise<string>) => ({ ping, close() {} }) as unknown as Redis;

  test('check() reports down once healthTimeout passes', async () => {
    const manager = new RedisConnectionManager(
      't',
      fakeClient(() => new Promise(() => {})),
      50,
    );

    expect(await manager.check()).toMatchObject({ status: 'down', error: 'timed out after 50ms' });
  });

  test('healthTimeout 0 or Infinity disables the limit', async () => {
    const slow = fakeClient(() => Bun.sleep(30).then(() => 'PONG'));

    expect(await new RedisConnectionManager('t', slow, 0).check()).toMatchObject({ status: 'up' });
    expect(await new RedisConnectionManager('t', slow, Infinity).check()).toMatchObject({
      status: 'up',
    });
    expect(await new RedisConnectionManager('t', slow, 2 ** 31).check()).toMatchObject({
      status: 'up',
    }); // beyond setTimeout's range
  });

  test('a NaN or negative healthTimeout is rejected instead of silently disabling the limit', async () => {
    expect(
      () =>
        new RedisConnectionManager(
          't',
          fakeClient(async () => 'PONG'),
          Number.NaN,
        ),
    ).toThrow(/healthTimeout must be/);

    for (const healthTimeout of [Number.NaN, -1]) {
      @Module({ imports: [RedisModule.forRoot({ url: 'redis://127.0.0.1:1', healthTimeout })] })
      class M {}
      await expect(Bunavel.create(M)).rejects.toThrow(/healthTimeout must be/);
    }
  });

  test('a refused connection fails boot within healthTimeout, not after ~30s of retries', async () => {
    @Module({ imports: [RedisModule.forRoot({ url: 'redis://127.0.0.1:1', healthTimeout: 300 })] })
    class M {}
    const start = performance.now();

    await expect(Bunavel.create(M)).rejects.toThrow(/could not connect.*timed out after 300ms/);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
