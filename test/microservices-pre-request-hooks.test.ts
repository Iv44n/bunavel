// Pre-request hooks on microservices: their order (options, then registered, before guards),
// short-circuits and refusals, and the context they set (AsyncLocalStorage, headers), on TCP
// and in-process.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Bunavel, Catch, Controller, Module, UseFilters, type ExceptionFilter } from 'bunavel';
import { MessagePattern, RpcException, Transport, type RpcContext } from 'bunavel/microservices';
import {
  closeAll,
  inProcessClient,
  startInProcess,
  startTcp,
  tcpClient,
  until,
} from './fixtures/microservices-helpers';

afterEach(closeAll);
// Shared with other files in the same run: start each test empty.
beforeEach(() => void (log.length = 0));
afterEach(() => void (log.length = 0));

import { HandlersModule, log, step, tenant } from './fixtures/pre-request-hooks';

describe('pre-request hooks', () => {
  test('run in order, options first, before guards, on messages and events (TCP)', async () => {
    const app = await Bunavel.createMicroservice(HandlersModule, {
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
      preRequestHooks: [step('a')],
    });

    app.registerPreRequestHook(step('b'), step('c'));
    await app.listen();

    try {
      const client = tcpClient(app.port!);

      expect(await client.send('who', null)).toEqual({ tenant: null });
      expect(log).toEqual(['a>', 'b>', 'c>', 'guard', 'interceptor', 'handler', '<c', '<b', '<a']);
      log.length = 0;
      await client.emit('seen', null);
      await until(() => log.includes('<a'));
      expect(log).toEqual([
        'a>',
        'b>',
        'c>',
        'guard',
        'interceptor',
        'event:-:-',
        '<c',
        '<b',
        '<a',
      ]);
    } finally {
      await app.close();
    }
  });

  test('set context for the whole call: AsyncLocalStorage around next(), from a header', async () => {
    const { bus } = await startInProcess(HandlersModule, (app) =>
      app.registerPreRequestHook((ctx, next) => tenant.run(ctx.header('x-tenant') ?? 'none', next)),
    );
    const client = inProcessClient(bus);

    expect(await client.send('who', null, { headers: { 'x-tenant': 'acme' } })).toEqual({
      tenant: 'acme',
    });
    expect(await client.send('who', null)).toEqual({ tenant: 'none' });
    await client.emit('seen', null, { headers: { 'x-tenant': 'globex' } });
    await until(() => log.some((l) => l.startsWith('event:')));
    expect(log.find((l) => l.startsWith('event:'))).toBe('event:globex:globex');
  });

  test('the same over TCP, where headers travel in the packet', async () => {
    const { port } = await startTcp(HandlersModule, (app) =>
      app.registerPreRequestHook((ctx, next) => tenant.run(ctx.header('x-tenant') ?? 'none', next)),
    );

    expect(await tcpClient(port).send('who', null, { headers: { 'x-tenant': 'tcp' } })).toEqual({
      tenant: 'tcp',
    });
  });

  test('a hook that returns without next() answers; guards and the handler never run', async () => {
    const { bus } = await startInProcess(HandlersModule, (app) =>
      app.registerPreRequestHook(step('outer'), (ctx) => {
        log.push(`cached ${ctx.pattern}`);

        return { tenant: 'from cache' };
      }),
    );

    expect(await inProcessClient(bus).send('who', null)).toEqual({ tenant: 'from cache' });
    expect(log).toEqual(['outer>', 'cached who', '<outer']);
  });

  test('a hook that throws refuses the message: filters see it, the handler never runs', async () => {
    @Catch(RpcException)
    class Rewrite implements ExceptionFilter<RpcException, RpcContext> {
      catch(error: RpcException) {
        log.push('filter');
        throw new RpcException({ refused: error.getError() });
      }
    }
    @Controller()
    @UseFilters(Rewrite)
    class Filtered {
      @MessagePattern('guarded')
      guarded() {
        log.push('handler');

        return 'ok';
      }
    }
    @Module({ controllers: [Filtered] })
    class FilteredModule {}

    const { bus } = await startInProcess(FilteredModule, (app) =>
      app.registerPreRequestHook((ctx, next) => {
        if (ctx.header('x-key') !== 'secret') throw new RpcException('no key');

        return next();
      }),
    );
    const client = inProcessClient(bus);

    await expect(client.send('guarded', null).toPromise()).rejects.toMatchObject({
      error: { refused: 'no key' },
    });
    expect(log).toEqual(['filter']);
    expect(await client.send('guarded', null, { headers: { 'x-key': 'secret' } })).toBe('ok');
  });

  test('a hook can catch what the rest threw and answer instead; next() runs once', async () => {
    @Controller()
    class Failing {
      @MessagePattern('boom')
      boom() {
        throw new RpcException('boom');
      }
      @MessagePattern('fine')
      fine() {
        return 'fine';
      }
    }
    @Module({ controllers: [Failing] })
    class FailingModule {}

    const errors: unknown[] = [];
    const { bus } = await startInProcess(FailingModule, (app) =>
      app.registerPreRequestHook(async (ctx, next) => {
        if (ctx.pattern === 'fine') {
          const first = await next();

          await next().catch((error: unknown) => errors.push(error));

          return first;
        }

        try {
          return await next();
        } catch {
          return 'recovered';
        }
      }),
    );
    const client = inProcessClient(bus);

    expect(await client.send('boom', null)).toBe('recovered');
    expect(await client.send('fine', null)).toBe('fine');
    expect(String(errors[0])).toContain('next() was called more than once');
  });

  test('a hook that awaits next() without returning still replies with the handler result', async () => {
    const { bus } = await startInProcess(HandlersModule, (app) =>
      app.registerPreRequestHook(async (_ctx, next) => {
        await next();
      }),
    );

    expect(await inProcessClient(bus).send('who', null)).toEqual({ tenant: null });
  });

  test('a hybrid app registers them on the microservice it connects', async () => {
    const http = await Bunavel.create(HandlersModule);
    const bus = `bus-${crypto.randomUUID()}`;

    http
      .connectMicroservice({ transport: Transport.IN_PROCESS, options: { name: bus } })
      .registerPreRequestHook((_ctx, next) => tenant.run('hybrid', next));
    await http.startAllMicroservices();

    try {
      expect(await inProcessClient(bus).send('who', null)).toEqual({ tenant: 'hybrid' });
    } finally {
      await http.close();
    }
  });

  test('registering after start is refused; a bad hook fails start', async () => {
    const { app } = await startInProcess(HandlersModule);

    expect(() => app.registerPreRequestHook(step('late'))).toThrow(
      'registerPreRequestHook() must be called before the microservice starts',
    );
    const bad = await Bunavel.createMicroservice(HandlersModule, {
      transport: Transport.IN_PROCESS,
      options: { name: `bus-${crypto.randomUUID()}` },
      preRequestHooks: [42 as never],
    });

    await expect(bad.listen()).rejects.toThrow('Pre-request hook #1 must be a function');
    await bad.close();
  });
});
