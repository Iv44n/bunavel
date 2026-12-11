import { afterEach, describe, expect, test } from 'bun:test';
import {
  Catch,
  Controller,
  ForbiddenException,
  Injectable,
  Module,
  HttpException,
  NotFoundException,
  Scope,
  SetMetadata,
  UseFilters,
  UseGuards,
  UseInterceptors,
  inject,
  type CanActivate,
  type Context,
  type ExceptionFilter,
  type Interceptor,
} from 'bunavel';
import {
  EventPattern,
  MessagePattern,
  NO_MESSAGE_HANDLER,
  RpcContext,
  RpcException,
  RpcValidationException,
  TcpContext,
  patternToRoute,
} from 'bunavel/microservices';
import { z } from 'zod';
import { closeAll, startTcp, tcpClient, until } from './fixtures/microservices-helpers';

afterEach(closeAll);

const caught = async (p: PromiseLike<unknown>): Promise<unknown> => {
  try {
    await p;
  } catch (error) {
    return error;
  }

  throw new Error('expected a rejection');
};

describe('patterns', () => {
  test('object patterns route by sorted keys', () => {
    expect(patternToRoute('sum')).toBe('sum');
    expect(patternToRoute(42)).toBe('42');
    expect(patternToRoute({ role: 'math', cmd: 'sum' })).toBe('{"cmd":"sum","role":"math"}');
    expect(patternToRoute({ b: { y: 1, x: 'a"b' }, a: true })).toBe(
      '{"a":true,"b":{"x":"a\\"b","y":1}}',
    );
  });

  test('a handler answers string and object patterns, in any key order', async () => {
    @Controller()
    class Math {
      @MessagePattern({ cmd: 'sum', role: 'math' })
      sum(data: number[]) {
        return data.reduce((a, b) => a + b, 0);
      }
      @MessagePattern('echo')
      echo(data: unknown, ctx: TcpContext, rpc: RpcContext) {
        return { data, pattern: ctx.getPattern(), kind: rpc.kind, tcp: ctx instanceof TcpContext };
      }
    }
    @Module({ controllers: [Math] })
    class AppModule {}
    const { port } = await startTcp(AppModule);
    const client = tcpClient(port);

    expect(await client.send({ role: 'math', cmd: 'sum' }, [1, 2, 3])).toBe(6);
    expect(await client.send({ cmd: 'sum', role: 'math' }, [4])).toBe(4);
    expect(await client.send('echo', { a: 1 })).toEqual({
      data: { a: 1 },
      pattern: 'echo',
      kind: 'message',
      tcp: true,
    });
  });

  test('handlers on providers work too; one method may take several patterns', async () => {
    @Injectable()
    class Greeter {
      @MessagePattern(['hi', { cmd: 'hello' }])
      hi(name: string) {
        return `hi ${name}`;
      }
    }
    @Module({ providers: [Greeter] })
    class AppModule {}
    const { port } = await startTcp(AppModule);
    const client = tcpClient(port);

    expect(await client.send('hi', 'a')).toBe('hi a');
    expect(await client.send({ cmd: 'hello' }, 'b')).toBe('hi b');
  });

  test('two message handlers for one pattern fail at startup', async () => {
    @Controller()
    class A {
      @MessagePattern('x')
      a() {}
      @MessagePattern('x')
      b() {}
    }
    @Module({ controllers: [A] })
    class AppModule {}
    await expect(startTcp(AppModule)).rejects.toThrow("Duplicate @MessagePattern('x')");
  });

  test('decorating a static method is refused', () => {
    expect(() => {
      class A {
        @MessagePattern('x')
        static a() {}
      }

      return A;
    }).toThrow("can't be used on static method");
  });
});

describe('replies', () => {
  test('a Promise, undefined, and a streamed async iterable', async () => {
    @Controller()
    class C {
      @MessagePattern('later')
      async later(n: number) {
        await Bun.sleep(5);

        return n * 2;
      }
      @MessagePattern('nothing')
      nothing() {}
      @MessagePattern('count')
      async *count(n: number) {
        for (let i = 0; i < n; i++) yield i;
      }
      @MessagePattern('empty')
      async *empty() {}
    }
    @Module({ controllers: [C] })
    class AppModule {}
    const { port } = await startTcp(AppModule);
    const client = tcpClient(port);

    expect(await client.send('later', 21)).toBe(42);
    expect(await client.send('nothing', null)).toBeUndefined();
    const seen: number[] = [];

    for await (const n of client.send<number>('count', 4)) seen.push(n);

    expect(seen).toEqual([0, 1, 2, 3]);
    // Awaiting a stream resolves to its last value.
    expect(await client.send('count', 3)).toBe(2);
    const none: unknown[] = [];

    for await (const n of client.send('empty', null)) none.push(n);

    expect(none).toEqual([]);
  });

  test('a ReplyStream is cold, sends once however often it is awaited, and is consumed one way', async () => {
    let calls = 0;

    @Controller()
    class C {
      @MessagePattern('count')
      count() {
        return ++calls;
      }
    }
    @Module({ controllers: [C] })
    class AppModule {}
    const { port } = await startTcp(AppModule);
    const client = tcpClient(port);
    const reply = client.send('count', null);

    await Bun.sleep(20);
    expect(calls).toBe(0);
    expect(await reply).toBe(1);
    expect(await reply).toBe(1);
    expect(calls).toBe(1);
    expect(() => reply[Symbol.asyncIterator]()).toThrow('cannot be iterated');
  });

  test('an error thrown midway through a stream ends it with the error', async () => {
    @Controller()
    class C {
      @MessagePattern('broken')
      async *broken() {
        yield 1;
        throw new RpcException({ code: 'BROKEN' });
      }
    }
    @Module({ controllers: [C] })
    class AppModule {}
    const { port } = await startTcp(AppModule);
    const client = tcpClient(port);
    const seen: unknown[] = [];
    const error = await caught(
      (async () => {
        for await (const v of client.send('broken', null)) seen.push(v);
      })(),
    );

    expect(seen).toEqual([1]);
    expect((error as RpcException).getError()).toEqual({ code: 'BROKEN' });
  });

  test('breaking out of a streamed reply abandons it', async () => {
    @Controller()
    class C {
      @MessagePattern('forever')
      async *forever() {
        for (let i = 0; ; i++) {
          yield i;
          await Bun.sleep(1);
        }
      }
    }
    @Module({ controllers: [C] })
    class AppModule {}
    const { port } = await startTcp(AppModule);
    const client = tcpClient(port);
    const seen: number[] = [];

    for await (const n of client.send<number>('forever', null)) {
      seen.push(n);

      if (seen.length === 3) break;
    }

    expect(seen).toEqual([0, 1, 2]);
  });
});

describe('events', () => {
  test('every event handler of a pattern runs; emit() of a message pattern runs its handler', async () => {
    const got: string[] = [];

    @Controller()
    class A {
      @EventPattern('user.created')
      one(user: { id: number }) {
        got.push(`one:${user.id}`);
      }
      @MessagePattern('msg')
      msg(data: string) {
        got.push(`msg:${data}`);
      }
    }
    @Injectable()
    class B {
      @EventPattern('user.created')
      async two(user: { id: number }, ctx: TcpContext, rpc: RpcContext) {
        got.push(`two:${user.id}:${rpc.kind}:${rpc.id}:${ctx.getPattern()}`);
      }
    }
    @Module({ controllers: [A], providers: [B] })
    class AppModule {}
    const { port } = await startTcp(AppModule);
    const client = tcpClient(port);

    await client.emit('user.created', { id: 7 });
    await client.emit('msg', 'x');
    await until(() => got.length === 3);
    expect(got.sort()).toEqual(['msg:x', 'one:7', 'two:7:event:undefined:user.created']);
  });

  test('a failing event handler is logged; an event nobody handles is logged', async () => {
    @Controller()
    class A {
      @EventPattern('boom')
      boom() {
        throw new Error('event failed');
      }
    }
    @Module({ controllers: [A] })
    class AppModule {}
    const { port, logs } = await startTcp(AppModule);
    const client = tcpClient(port);

    await client.emit('boom', null);
    await client.emit('nobody', null);
    await until(() => logs.errors.length === 2);
    expect(logs.errors.map((e) => e.message).sort()).toEqual([
      'There is no matching event handler defined in the remote service. Event pattern: nobody',
      'Unhandled error in EVENT boom:',
    ]);
    const failed = logs.errors.find((e) => e.message.includes('boom'));

    expect((failed!.error as Error).message).toBe('event failed');
  });
});

describe('errors', () => {
  class OutOfStock extends Error {}

  @Controller()
  class Errors {
    @MessagePattern('rpc.object')
    object() {
      throw new RpcException({ code: 42, message: 'nope' });
    }
    @MessagePattern('rpc.string')
    string() {
      throw new RpcException('plain');
    }
    @MessagePattern('rpc.wrapped-error')
    wrapped() {
      throw new RpcException(new Error('has secrets'));
    }
    @MessagePattern('crash')
    async crash() {
      throw new OutOfStock('secret detail');
    }
    @MessagePattern('http')
    http() {
      throw new NotFoundException('No such user');
    }
    @MessagePattern('http.body')
    httpBody() {
      throw new HttpException(409, { status: 'conflict', statusCode: 1, message: 'Taken' });
    }
  }
  @Module({ controllers: [Errors] })
  class ErrorsModule {}

  test('RpcExceptions are sent as error replies; other errors as Internal server error, logged', async () => {
    const { port, logs } = await startTcp(ErrorsModule);
    const client = tcpClient(port);
    const err = async (pattern: string) =>
      ((await caught(client.send(pattern, null))) as RpcException).getError();

    expect(await err('rpc.object')).toEqual({ code: 42, message: 'nope' });
    expect(await err('rpc.string')).toEqual({ status: 'error', message: 'plain' });
    expect(await err('rpc.wrapped-error')).toEqual({
      status: 'error',
      message: 'Internal server error',
    });
    expect(await err('crash')).toEqual({ status: 'error', message: 'Internal server error' });
    expect(await err('missing')).toBe(NO_MESSAGE_HANDLER);
    expect(logs.errors.map((e) => (e.error as Error).message)).toEqual([
      'has secrets',
      'secret detail',
    ]);
  });

  test('an HttpException from a shared service keeps its status and message', async () => {
    const { port } = await startTcp(ErrorsModule);
    const error = (await caught(tcpClient(port).send('http', null))) as RpcException;

    expect(error).toBeInstanceOf(RpcException);
    expect(error.message).toBe('No such user');
    expect(error.getError()).toEqual({ status: 'error', statusCode: 404, message: 'No such user' });
    // The body can't override the packet's status or the exception's statusCode.
    const body = (await caught(tcpClient(port).send('http.body', null))) as RpcException;

    expect(body.getError()).toEqual({ status: 'error', statusCode: 409, message: 'Taken' });
  });

  test('onUnhandledError can be replaced', async () => {
    const seen: string[] = [];
    const { port } = await startTcp(ErrorsModule, (app) => {
      app.onUnhandledError = (error, ctx) =>
        seen.push(`${ctx.pattern}:${(error as Error).message}`);
    });

    await caught(tcpClient(port).send('crash', null));
    expect(seen).toEqual(['crash:secret detail']);
  });
});

describe('guards, pipes, interceptors and filters', () => {
  const ROLE = Symbol('role');

  class RoleGuard implements CanActivate<RpcContext> {
    canActivate(ctx: RpcContext) {
      const need = ctx.route.metadata.get(ROLE);

      return need === undefined || (ctx.data as { role?: string })?.role === need;
    }
  }

  /** Works on HTTP and RPC alike. */
  class AsyncAuthGuard implements CanActivate<Context | RpcContext> {
    async canActivate(ctx: Context | RpcContext) {
      if (!(ctx instanceof RpcContext)) return false;

      ctx.user = { id: 'u1' } as never;

      return (ctx.data as { token?: string })?.token === 'ok';
    }
  }

  class Wrap implements Interceptor<RpcContext> {
    async intercept(ctx: RpcContext, next: () => Promise<unknown>) {
      ctx.state.set('t', 1);

      return { wrapped: await next(), pattern: ctx.pattern };
    }
  }

  class Insufficient extends Error {}

  @Catch(Insufficient)
  class InsufficientFilter implements ExceptionFilter<Insufficient, RpcContext> {
    catch(error: Insufficient, ctx: RpcContext) {
      return { fallback: true, pattern: ctx.pattern, message: error.message };
    }
  }

  @Catch()
  class RethrowFilter implements ExceptionFilter<unknown, RpcContext> {
    catch(error: unknown) {
      throw new RpcException({ status: 'error', message: `filtered: ${(error as Error).message}` });
    }
  }

  @Controller()
  @UseGuards(RoleGuard)
  class Admin {
    @MessagePattern('open')
    open() {
      return 'open';
    }

    @MessagePattern('admin')
    @SetMetadata(ROLE, 'admin')
    admin() {
      return 'admin ok';
    }

    @MessagePattern('auth')
    @UseGuards(AsyncAuthGuard)
    auth(_data: unknown, _ctx: TcpContext, rpc: RpcContext) {
      return rpc.user;
    }

    @MessagePattern('wrapped')
    @UseInterceptors(Wrap)
    wrapped(_d: unknown, _c: TcpContext, rpc: RpcContext) {
      return rpc.state.get('t');
    }

    @MessagePattern('validated', {
      schema: z.object({ n: z.coerce.number().int(), tags: z.array(z.string()).default([]) }),
    })
    validated(data: { n: number; tags: string[] }) {
      return data;
    }

    @MessagePattern('insufficient')
    @UseFilters(InsufficientFilter, RethrowFilter)
    insufficient(kind: string) {
      throw kind === 'known' ? new Insufficient('low balance') : new Error('other');
    }

    @MessagePattern('forbidden-http')
    forbiddenHttp() {
      throw new ForbiddenException();
    }
  }
  @Module({ controllers: [Admin] })
  class AppModule {}

  test('class and method guards; a false guard sends Forbidden resource', async () => {
    const { port } = await startTcp(AppModule);
    const client = tcpClient(port);

    expect(await client.send('open', null)).toBe('open');
    expect(await client.send('admin', { role: 'admin' })).toBe('admin ok');
    const denied = (await caught(client.send('admin', { role: 'user' }))) as RpcException;

    expect(denied.getError()).toEqual({ status: 'error', message: 'Forbidden resource' });
    expect(await client.send('auth', { token: 'ok' })).toEqual({ id: 'u1' });
    expect(((await caught(client.send('auth', {}))) as RpcException).message).toBe(
      'Forbidden resource',
    );
  });

  test('interceptors wrap the handler', async () => {
    const { port } = await startTcp(AppModule);

    expect(await tcpClient(port).send('wrapped', null)).toEqual({ wrapped: 1, pattern: 'wrapped' });
  });

  test('a schema validates and parses the payload; failures list the issues', async () => {
    const { port } = await startTcp(AppModule);
    const client = tcpClient(port);

    expect(await client.send('validated', { n: '5' })).toEqual({ n: 5, tags: [] });
    const error = (await caught(client.send('validated', { n: 'x', tags: [1] }))) as RpcException;

    expect(error).toBeInstanceOf(RpcException);
    const body = error.getError() as { status: string; message: string; issues: unknown[] };

    expect(body.status).toBe('error');
    expect(body.message).toBe('Validation failed');
    expect(body.issues).toEqual([
      { path: 'n', message: expect.any(String) },
      { path: 'tags.0', message: expect.any(String) },
    ]);
    expect(new RpcValidationException([]).getError()).toEqual({
      status: 'error',
      message: 'Validation failed',
      issues: [],
    });
  });

  test('filters: @Catch(type) returns a reply, a catch-all rethrows as an error', async () => {
    const { port } = await startTcp(AppModule);
    const client = tcpClient(port);

    expect(await client.send('insufficient', 'known')).toEqual({
      fallback: true,
      pattern: 'insufficient',
      message: 'low balance',
    });
    expect(
      ((await caught(client.send('insufficient', 'other'))) as RpcException).getError(),
    ).toEqual({ status: 'error', message: 'filtered: other' });
  });

  test('global guards, interceptors and filters apply to every handler', async () => {
    const order: string[] = [];

    class Global implements CanActivate<RpcContext> {
      canActivate(ctx: RpcContext) {
        order.push(`guard:${ctx.pattern}`);

        return ctx.pattern !== 'admin';
      }
    }
    class Timing implements Interceptor<RpcContext> {
      intercept(_ctx: RpcContext, next: () => Promise<unknown>) {
        order.push('interceptor');

        return next();
      }
    }
    @Catch()
    class All implements ExceptionFilter<unknown, RpcContext> {
      catch(error: unknown) {
        return { caught: (error as Error).message };
      }
    }
    const { port } = await startTcp(AppModule, (app) =>
      app.useGlobalGuards(Global).useGlobalInterceptors(new Timing()).useGlobalFilters(All),
    );
    const client = tcpClient(port);

    expect(await client.send('open', null)).toBe('open');
    expect(await client.send('admin', { role: 'admin' })).toEqual({ caught: 'Forbidden resource' });
    expect(await client.send('forbidden-http', null)).toEqual({ caught: 'Forbidden' });
    expect(order.slice(0, 2)).toEqual(['guard:open', 'interceptor']);
  });

  test('request-scoped controllers and guards get one instance per message', async () => {
    let built = 0;

    @Injectable({ scope: Scope.REQUEST })
    class PerMessage {
      readonly n = ++built;
    }
    @Controller()
    class Scoped {
      private readonly per = inject(PerMessage);
      @MessagePattern('which')
      which() {
        return this.per.n;
      }
    }
    @Module({ controllers: [Scoped], providers: [PerMessage] })
    class ScopedModule {}
    const { port } = await startTcp(ScopedModule);
    const client = tcpClient(port);

    expect(await client.send('which', null)).toBe(1);
    expect(await client.send('which', null)).toBe(2);
  });
});
