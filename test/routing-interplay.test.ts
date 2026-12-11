// Versions and the global prefix with guards, interceptors, module middleware selectors, and
// the observed 404 (access log and span) for a version nothing answers.
import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  UseGuards,
  UseInterceptors,
  Version,
  type Application,
  type CanActivate,
  type ConfiguresMiddleware,
  type Context,
  type Interceptor,
  type MiddlewareConsumer,
  type Next,
  type VersioningOptions,
} from 'bunavel';
import { Logger, LoggerModule } from 'bunavel/logger';
import { captureLogs, testLoggerOptions } from 'bunavel/logger/testing';
import { Telemetry, TelemetryModule } from 'bunavel/telemetry';
import { attr, OtlpCollector } from './fixtures/otlp-collector';

const apps: Application[] = [];
const stops: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();

  for (const stop of stops.splice(0)) await stop();
});

const seen: string[] = [];

class VersionGuard implements CanActivate {
  canActivate(ctx: Context) {
    seen.push(`guard ${ctx.route.path} ${ctx.route.version ?? '-'}`);

    return ctx.headers.get('x-deny') === null;
  }
}

class Tag implements Interceptor {
  async intercept(ctx: Context, next: () => Promise<unknown>) {
    const out = await next();

    return { ...(out as object), via: `${ctx.route.version ?? 'none'}@${ctx.route.path}` };
  }
}

@Controller('cats')
@UseGuards(VersionGuard)
@UseInterceptors(Tag)
class Cats {
  @Get()
  @Version('1')
  v1() {
    return { v: 1 };
  }

  @Get()
  @Version('2')
  v2() {
    return { v: 2 };
  }
}

@Controller('dogs')
class Dogs {
  @Get()
  list() {
    return { dogs: true };
  }
}

const mark =
  (name: string) =>
  async (ctx: Context, next: Next): Promise<Response> => {
    const res = await next();

    res.headers.append('x-mw', name);

    return res;
  };

async function make(
  versioning: VersioningOptions,
  configure: (consumer: MiddlewareConsumer) => void = () => {},
  prefix?: string,
  imports: unknown[] = [],
) {
  @Module({ controllers: [Cats, Dogs], imports: imports as never })
  class AppModule implements ConfiguresMiddleware {
    configure(consumer: MiddlewareConsumer) {
      configure(consumer);
    }
  }
  const app = await Bunavel.create(AppModule);

  app.enableVersioning(versioning);

  if (prefix) app.setGlobalPrefix(prefix);

  apps.push(app);

  return app;
}

describe('guards and interceptors', () => {
  test('see the served path and version, per version', async () => {
    seen.length = 0;
    const app = await make({ type: 'uri' }, () => {}, 'api');

    expect(await (await app.handle('/api/v2/cats')).json()).toEqual({
      v: 2,
      via: '2@/api/v2/cats',
    });
    expect(seen).toEqual(['guard /api/v2/cats 2']);
    expect((await app.handle('/api/v1/cats', { headers: { 'x-deny': '1' } })).status).toBe(403);
  });

  test('under header versioning they run only on the chosen handler', async () => {
    seen.length = 0;
    const app = await make({ type: 'header', header: 'x-v' });
    const res = await app.handle('/cats', { headers: { 'x-v': '1' } });

    expect(await res.json()).toEqual({ v: 1, via: '1@/cats' });
    expect(seen).toEqual(['guard /cats 1']);
    // A version nothing answers never reaches a guard.
    expect((await app.handle('/cats', { headers: { 'x-v': '7' } })).status).toBe(404);
    expect(seen).toHaveLength(1);
  });
});

describe('middleware selectors', () => {
  test('a path pattern covers the prefix and every URI version', async () => {
    const app = await make(
      { type: 'uri' },
      (c) => {
        c.apply(mark('cats')).forRoutes('cats');
        c.apply(mark('v2-only')).forRoutes({ path: 'cats', version: '2' });
        c.apply(mark('dogs')).exclude('dogs').forRoutes('*');
      },
      'api',
    );

    expect((await app.handle('/api/v1/cats')).headers.get('x-mw')).toBe('dogs, cats'); // appended on the way out: innermost first
    expect((await app.handle('/api/v2/cats')).headers.get('x-mw')).toBe('dogs, v2-only, cats');
    expect((await app.handle('/api/dogs')).headers.get('x-mw')).toBeNull();
  });

  test('version-limited targets and controller classes under header versioning', async () => {
    const app = await make({ type: 'header', header: 'x-v' }, (c) => {
      c.apply(mark('v1')).forRoutes({ path: '/cats', version: '1' });
      c.apply(mark('class')).forRoutes(Cats);
    });
    const as = (v: string) => app.handle('/cats', { headers: { 'x-v': v } });

    expect((await as('1')).headers.get('x-mw')).toBe('class, v1');
    expect((await as('2')).headers.get('x-mw')).toBe('class');
  });

  test('a pattern that matches no route in any form still warns once', async () => {
    const warn = console.warn;
    const warnings: string[] = [];

    console.warn = (m: string) => void warnings.push(m);

    try {
      const app = await make(
        { type: 'uri' },
        (c) => c.apply(mark('x')).forRoutes('cats', 'birds'),
        'api',
      );

      await app.init();
    } finally {
      console.warn = warn;
    }

    expect(warnings.filter((w) => w.includes('matches no routes'))).toEqual([
      "[bunavel] AppModule: middleware forRoutes('birds') matches no routes",
    ]);
  });
});

describe('the 404 for a version nothing answers', () => {
  test('is observed like an unmatched path: an access line', async () => {
    const app = await make({ type: 'header', header: 'x-v' }, () => {}, undefined, [
      LoggerModule.forRoot(testLoggerOptions()),
    ]);

    await app.init();
    const logs = captureLogs(app.get(Logger));
    const res = await app.handle('/cats', { headers: { 'x-v': '9' } });

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ statusCode: 404 });
    expect(logs.find('GET /cats 404')?.level).toBe('warn');
    const uri = await make({ type: 'uri' }, () => {}, undefined, [
      LoggerModule.forRoot(testLoggerOptions()),
    ]);

    await uri.init();
    const uriLogs = captureLogs(uri.get(Logger));

    expect((await uri.handle('/v9/cats')).status).toBe(404);
    expect(uriLogs.find('GET /v9/cats 404')?.level).toBe('warn');
  });

  test('and traced: a method-only span with status 404', async () => {
    const collector = new OtlpCollector().start();

    stops.push(() => collector.stop());
    const app = await make({ type: 'media-type' }, () => {}, undefined, [
      TelemetryModule.forRoot({
        serviceName: 'tests',
        tracing: { exporter: { endpoint: collector.url }, batch: { scheduledDelayMillis: 60_000 } },
      }),
    ]);

    await app.init();
    await app.handle('/cats', { headers: { accept: 'application/json;v=2' } });
    await app.handle('/cats', { headers: { accept: 'application/json;v=5' } });
    await app.get(Telemetry).forceFlush();
    expect(attr(collector.span('GET /cats')!.attributes, 'http.response.status_code')).toBe(200);
    expect(attr(collector.span('GET')!.attributes, 'http.response.status_code')).toBe(404);
  });
});
