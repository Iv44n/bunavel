// Pre-request hooks: class hooks and the module they come from, streamed replies in the
// hook's context, and next() called twice.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, inject } from 'bunavel';
import {
  Transport,
  type PreRequestHookHandler,
  type PreRequestNext,
  type RpcContext,
} from 'bunavel/microservices';
import { closeAll, inProcessClient, startInProcess } from './fixtures/microservices-helpers';
import { HandlersModule, tenant } from './fixtures/pre-request-hooks';

afterEach(closeAll);

describe('pre-request hooks: class hooks', () => {
  test('a class hook a non-root module provides is that provider, injecting its services', async () => {
    class Audit {
      readonly seen: string[] = [];
    }
    class AuditHook implements PreRequestHookHandler {
      private readonly audit = inject(Audit);
      handle(ctx: RpcContext, next: PreRequestNext) {
        this.audit.seen.push(`${ctx.kind}:${ctx.pattern}`);

        return next();
      }
    }
    // AuditHook isn't exported: the root can't see it, but its module built it.
    @Module({ providers: [Audit, AuditHook], exports: [Audit] })
    class AuditModule {}
    @Module({ imports: [HandlersModule, AuditModule] })
    class Root {}

    const { app, bus } = await startInProcess(Root, (a) => a.registerPreRequestHook(AuditHook));

    await inProcessClient(bus).send('who', null);
    expect(app.get(Audit).seen).toEqual(['message:who']);
  });

  test('a class whose handle is an arrow property is a class hook too', async () => {
    class ArrowHook {
      readonly seen: string[] = [];
      handle = (ctx: RpcContext, next: PreRequestNext) => {
        this.seen.push(ctx.pattern);

        return next();
      };
    }
    @Module({ imports: [HandlersModule], providers: [ArrowHook] })
    class Root {}

    const { app, bus } = await startInProcess(Root, (a) => a.registerPreRequestHook(ArrowHook));

    expect(await inProcessClient(bus).send('who', null)).toEqual({ tenant: null });
    expect(app.get(ArrowHook).seen).toEqual(['who']);
  });

  test('a class hook no module provides fails start, rather than building a second copy', async () => {
    class Loose {
      handle(_ctx: RpcContext, next: PreRequestNext) {
        return next();
      }
    }
    const app = await Bunavel.createMicroservice(HandlersModule, {
      transport: Transport.IN_PROCESS,
      options: { name: `bus-${crypto.randomUUID()}` },
    });

    app.registerPreRequestHook(Loose);
    await expect(app.listen()).rejects.toThrow(
      'Pre-request hook Loose is not a provider of any module',
    );
    await app.close();
  });
});

describe('pre-request hooks: streams and next()', () => {
  test("a streamed reply's body runs in the context the hook set around next()", async () => {
    const { bus } = await startInProcess(HandlersModule, (app) =>
      app.registerPreRequestHook((_ctx, next) => tenant.run('streaming', next)),
    );
    const items: unknown[] = [];

    for await (const item of inProcessClient(bus).send('stream', null)) items.push(item);

    expect(items).toEqual(['streaming', 'streaming']);
  });

  test('a second next() rejects, handled: no unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    let second: unknown;
    const onUnhandled = (e: unknown) => void unhandled.push(e);

    process.on('unhandledRejection', onUnhandled);

    try {
      const { bus } = await startInProcess(HandlersModule, (app) =>
        app.registerPreRequestHook(async (_ctx, next) => {
          const out = await next();

          second = next(); // never awaited

          return out;
        }),
      );

      expect(await inProcessClient(bus).send('who', null)).toEqual({ tenant: null });
      await Bun.sleep(10);
      expect(unhandled).toEqual([]);
      await expect(second as Promise<unknown>).rejects.toThrow(
        'next() was called more than once in a pre-request hook',
      );
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
