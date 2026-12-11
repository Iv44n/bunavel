import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Catch,
  Controller,
  Injectable,
  Module,
  Post,
  Scope,
  SetMetadata,
  UseFilters,
  UseGuards,
  UseInterceptors,
  inject,
  REQUEST,
  type Application,
  type CanActivate,
  type Context,
  type ExceptionFilter,
  type Interceptor,
} from 'bunavel';
import { connectWs, WsTestError } from 'bunavel/testing';
import { SubscribeMessage, WebSocketGateway, WsContext, WsException, type WsCtx } from 'bunavel/ws';
import { z } from 'zod';
import { listenLocal } from './fixtures/listen';

type AnyCtx = Context | WsContext;
const log: string[] = [];
const ROLE = Symbol('role');

/** Guards and interceptors that record where they run, for HTTP routes and messages alike. */
const guard = (name: string): CanActivate<AnyCtx> => ({
  canActivate: () => {
    log.push(`guard:${name}`);

    return true;
  },
});
const interceptor = (name: string): Interceptor<AnyCtx> => ({
  async intercept(_ctx, next) {
    log.push(`before:${name}`);
    const out = await next();

    log.push(`after:${name}`);

    return out;
  },
});
const Recorded = z.object({ n: z.number() }).transform((v) => {
  log.push('validate');

  return v;
});

@Controller('/order')
@UseGuards(guard('class'))
@UseInterceptors(interceptor('class'))
class OrderController {
  @Post('/')
  @UseGuards(guard('method'))
  @UseInterceptors(interceptor('method'))
  run() {
    log.push('handler');

    return { ok: true };
  }
}

@WebSocketGateway('/order', { origin: '*', inheritAppConfig: true, classGuards: 'both' })
@UseGuards(guard('class'))
@UseInterceptors(interceptor('class'))
class OrderGateway {
  @SubscribeMessage('run', Recorded)
  @UseGuards(guard('method'))
  @UseInterceptors(interceptor('method'))
  run() {
    log.push('handler');

    return { ok: true };
  }
}

class Boom extends Error {}
class Other extends Error {}

@Catch(Boom)
class MethodFilter implements ExceptionFilter<Boom, WsContext> {
  catch(error: Boom, ctx: WsContext) {
    return { handledBy: 'method', message: error.message, event: ctx.getPattern() };
  }
}
@Catch(Other)
class ClassFilter implements ExceptionFilter<Other, WsContext> {
  catch(_error: Other, ctx: WsContext) {
    ctx.client.send('notice', 'class filter ran');
    throw new WsException({ message: 'Rewritten', code: 'E_CLASS' });
  }
}

/** Allows a message when the role in the handler's metadata matches the `role` query of the upgrade. */
class RoleGuard implements CanActivate<WsContext> {
  canActivate(ctx: WsContext) {
    const want = ctx.route.metadata.get(ROLE);

    return want === undefined || new URL(ctx.req.url).searchParams.get('role') === want;
  }
}

@Injectable({ scope: Scope.REQUEST })
class Connection {
  readonly name = new URL(inject(REQUEST).req.url).searchParams.get('name') ?? 'anon';
  messages = 0;
}
class CountingGuard implements CanActivate<AnyCtx> {
  static seen = new Set<Connection>();
  private readonly connection = inject(Connection);
  canActivate() {
    CountingGuard.seen.add(this.connection);
    this.connection.messages++;

    return true;
  }
}

@WebSocketGateway('/pipe', { origin: '*', classGuards: 'both' })
@UseGuards(RoleGuard)
@UseFilters(ClassFilter)
class PipeGateway {
  @SubscribeMessage('admin')
  @SetMetadata(ROLE, 'admin')
  admin() {
    return 'secret';
  }

  @SubscribeMessage('deny')
  @UseGuards({ canActivate: async () => false })
  deny() {
    return 'never';
  }

  @SubscribeMessage('boom')
  @UseFilters(MethodFilter)
  boom(): never {
    throw new Boom('boom!');
  }

  @SubscribeMessage('other')
  @UseFilters(MethodFilter)
  other(): never {
    throw new Other('other!');
  }

  @SubscribeMessage('ws-exception')
  wsException(): never {
    throw new WsException({ message: 'Room is full', code: 'ROOM_FULL' });
  }

  @SubscribeMessage('context')
  context(ctx: WsCtx) {
    return {
      type: ctx.getType(),
      pattern: ctx.getPattern(),
      data: ctx.getData(),
      id: ctx.getId(),
      same: ctx.getClient() === ctx.client && WsContext.create(ctx) === ctx,
      namespace: ctx.namespace.path,
      route: [ctx.route.method, ctx.route.path, ctx.route.handler],
    };
  }

  @SubscribeMessage('count')
  @UseGuards(CountingGuard)
  count() {
    return 'counted';
  }
}

@Module({ providers: [OrderGateway, PipeGateway, Connection], controllers: [OrderController] })
class AppModule {}

let app: Application;
let base: URL;

beforeAll(async () => {
  app = await Bunavel.create(AppModule);
  app.useGlobalGuards(guard('global'));
  app.useGlobalInterceptors(interceptor('global'));
  base = (await listenLocal(app)).url;
});
afterAll(() => app.close());

describe('message pipeline', () => {
  test('guards, interceptors and validation run in the same order as on an HTTP route', async () => {
    log.length = 0;
    const res = await fetch(new URL('/order', base), { method: 'POST' });

    expect(res.status).toBe(200);
    const http = [...log];

    log.length = 0;
    const ws = await connectWs(new URL('/order', base));

    // The upgrade ran the global and class guards.
    expect(log).toEqual(['guard:global', 'guard:class']);
    log.length = 0;
    expect(await ws.request('run', { n: 1 })).toEqual({ ok: true });
    // HTTP has no schema on that route; messages validate right before the handler.
    expect(log).toEqual(http.toSpliced(http.indexOf('handler'), 0, 'validate'));
    expect(log).toEqual([
      'guard:global',
      'guard:class',
      'guard:method',
      'before:global',
      'before:class',
      'before:method',
      'validate',
      'handler',
      'after:method',
      'after:class',
      'after:global',
    ]);
    await ws.close();
  });

  test('a guard denies a message with a Forbidden exception carrying the id', async () => {
    const ws = await connectWs(new URL('/pipe', base));

    ws.send('deny', undefined, 7);
    expect(await ws.next('exception')).toEqual({
      event: 'exception',
      data: { status: 'error', message: 'Forbidden resource' },
      id: 7,
    });
    // A class guard reading the handler's metadata and the upgrade request.
    await expect(ws.request('admin')).rejects.toThrow('Forbidden resource');
    await ws.close();
    const admin = await connectWs(new URL('/pipe?role=admin', base));

    expect(await admin.request('admin')).toBe('secret');
    await admin.close();
  });

  test('filters: method first, then class; a returned value is the reply', async () => {
    const ws = await connectWs(new URL('/pipe', base));

    expect(await ws.request('boom')).toEqual({
      handledBy: 'method',
      message: 'boom!',
      event: 'boom',
    });
    const error = await ws.request('other').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WsTestError);
    expect((error as WsTestError).payload).toEqual({
      status: 'error',
      message: 'Rewritten',
      code: 'E_CLASS',
    });
    expect((await ws.next('notice')).data).toBe('class filter ran');
    await ws.close();
  });

  test('WsException becomes an exception event with its fields', async () => {
    const ws = await connectWs(new URL('/pipe', base));

    ws.send('ws-exception', undefined, 'x1');
    expect(await ws.next()).toEqual({
      event: 'exception',
      data: { status: 'error', message: 'Room is full', code: 'ROOM_FULL' },
      id: 'x1',
    });
    await ws.close();
  });

  test('WsContext reads the client, data, pattern, id and route', async () => {
    const ws = await connectWs(new URL('/pipe', base));

    expect(await ws.request('context', { a: 1 })).toEqual({
      type: 'ws',
      pattern: 'context',
      data: { a: 1 },
      id: 't0',
      same: true,
      namespace: '/pipe',
      route: ['MESSAGE', 'context', 'context'],
    });
    expect(() => WsContext.create({})).toThrow(/not a WebSocket message context/);
    await ws.close();
  });

  test('a request-scoped message guard gets the connection scope', async () => {
    const ws = await connectWs(new URL('/pipe?name=ada', base));

    await ws.request('count');
    await ws.request('count');
    expect(await ws.request('count')).toBe('counted');
    // One Connection for the socket's three messages.
    expect([...CountingGuard.seen].map((c) => [c.name, c.messages])).toEqual([['ada', 3]]);
    await ws.close();
  });

  test('global enhancers skip messages without inheritAppConfig', async () => {
    log.length = 0;
    const ws = await connectWs(new URL('/pipe', base));

    expect(log).toEqual(['guard:global']);
    log.length = 0;
    await ws.request('context');
    expect(log).toEqual([]);
    await ws.close();
  });
});
