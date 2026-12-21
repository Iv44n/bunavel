import { afterEach, describe, expect, test } from 'bun:test';
import type { Server } from 'bun';
import {
  Bunavel,
  Controller,
  Get,
  Injectable,
  Module,
  Post,
  Static,
  UseGuards,
  type Application,
  type CanActivate,
  type ConfiguresMiddleware,
  type Context,
  type Ctx,
  type MiddlewareConsumer,
} from 'bunavel';
import { listenLocal } from './fixtures/listen';

let calls = 0;
let app: Application | undefined;
let server: Server<unknown> | undefined;

afterEach(async () => {
  calls = 0;
  await app?.close();
  app = undefined;
  server = undefined;
});

@Controller('/s')
class StaticController {
  @Static()
  @Get('/json')
  json() {
    calls++;

    return { ok: true };
  }

  @Static()
  @Get('/made')
  made(ctx: Ctx<'/made'>) {
    ctx.status(201).header('cache-control', 'max-age=60');

    return 'made';
  }

  @Get('/dynamic')
  dynamic() {
    calls++;

    return 'dynamic';
  }
}

async function start(module: new () => unknown): Promise<string> {
  app = await Bunavel.create(module);
  server = await listenLocal(app);

  return `http://127.0.0.1:${server.port}`;
}

describe('@Static()', () => {
  test('runs the handler once, and Bun sends the response with an ETag', async () => {
    @Module({ controllers: [StaticController] })
    class AppModule {}

    const base = await start(AppModule);

    for (let i = 0; i < 3; i++) {
      const res = await fetch(`${base}/s/json`);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(res.headers.get('etag')).toBeTruthy();
    }

    expect(calls).toBe(1);

    const etag = (await fetch(`${base}/s/json`)).headers.get('etag')!;

    expect((await fetch(`${base}/s/json`, { headers: { 'if-none-match': etag } })).status).toBe(
      304,
    );

    const head = await fetch(`${base}/s/json`, { method: 'HEAD' });

    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    // Other methods on the path still get the usual 404/405 handling.
    expect((await fetch(`${base}/s/json`, { method: 'POST' })).status).toBeGreaterThanOrEqual(400);
    expect(calls).toBe(1);
  });

  test('keeps the status and headers the handler set, and app.handle() answers the same', async () => {
    @Module({ controllers: [StaticController] })
    class AppModule {}

    const base = await start(AppModule);
    const res = await fetch(`${base}/s/made`);

    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('max-age=60');
    expect(await res.text()).toBe('made');

    for (let i = 0; i < 2; i++) {
      const local = await app!.handle(new Request('http://x/s/json'));

      expect(await local.json()).toEqual({ ok: true });
    }

    expect(calls).toBe(1);
  });

  test('is served as usual when a guard applies', async () => {
    @Injectable()
    class Allow implements CanActivate {
      canActivate() {
        return true;
      }
    }

    @Controller('/g')
    @UseGuards(Allow)
    class Guarded {
      @Static()
      @Get('/')
      root() {
        calls++;

        return 'guarded';
      }
    }

    @Module({ controllers: [Guarded], providers: [Allow] })
    class AppModule {}

    const base = await start(AppModule);

    for (let i = 0; i < 2; i++) {
      const res = await fetch(`${base}/g`);

      expect(await res.text()).toBe('guarded');
      expect(res.headers.get('etag')).toBeNull();
    }

    expect(calls).toBe(2);
  });

  test('is served as usual when middleware applies', async () => {
    @Module({ controllers: [StaticController] })
    class AppModule implements ConfiguresMiddleware {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply((ctx: Context, next: () => Response | Promise<Response>) => {
            ctx.header('x-mw', '1');

            return next();
          })
          .forRoutes('/s/json');
      }
    }

    const base = await start(AppModule);

    for (let i = 0; i < 2; i++) {
      const res = await fetch(`${base}/s/json`);

      expect(res.headers.get('x-mw')).toBe('1');
      expect(await res.json()).toEqual({ ok: true });
    }

    expect(calls).toBe(2);
    // A route without middleware stays native.
    expect((await fetch(`${base}/s/made`)).headers.get('etag')).toBeTruthy();
  });

  test('refuses routes whose answer could vary', async () => {
    const refuses = async (module: new () => unknown, message: RegExp) => {
      const a = await Bunavel.create(module);

      try {
        await expect(listenLocal(a)).rejects.toThrow(message);
      } finally {
        await a.close();
      }
    };

    @Controller()
    class PostRoute {
      @Static()
      @Post('/p')
      p() {
        return 1;
      }
    }

    @Controller()
    class ParamRoute {
      @Static()
      @Get('/u/:id')
      u() {
        return 1;
      }
    }

    @Controller()
    class AsyncRoute {
      @Static()
      @Get('/a')
      async a() {
        return 1;
      }
    }

    @Controller()
    class StreamRoute {
      @Static()
      @Get('/s')
      s() {
        return new ReadableStream();
      }
    }

    @Controller()
    class FailingRoute {
      @Static()
      @Get('/f')
      f(): string {
        throw new Error('not ready');
      }
    }

    @Controller('/t/:tenant')
    class TenantRoute {
      @Static()
      @Get('/health')
      health() {
        return 1;
      }
    }

    @Module({ controllers: [PostRoute] })
    class M1 {}
    @Module({ controllers: [ParamRoute] })
    class M2 {}
    @Module({ controllers: [AsyncRoute] })
    class M3 {}
    @Module({ controllers: [StreamRoute] })
    class M4 {}
    @Module({ controllers: [FailingRoute] })
    class M5 {}
    @Module({ controllers: [TenantRoute] })
    class M6 {}

    await refuses(M1, /PostRoute\.p: @Static\(\) doesn't apply: it's a POST route/);
    await refuses(M2, /ParamRoute\.u: @Static\(\) doesn't apply: its path '\/u\/:id'/);
    await refuses(M3, /AsyncRoute\.a: a @Static\(\) route must return its value synchronously/);
    await refuses(M4, /StreamRoute\.s: a @Static\(\) route's answer is sent from memory/);
    await refuses(M5, /FailingRoute\.f: the @Static\(\) handler failed at startup: not ready/);
    await refuses(
      M6,
      /TenantRoute\.health: @Static\(\) doesn't apply: its path '\/t\/:tenant\/health'/,
    );
  });
});
