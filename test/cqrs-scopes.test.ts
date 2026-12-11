import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Injectable,
  Module,
  REQUEST,
  RequestScope,
  Scope,
  inject,
  type Application,
} from 'bunavel';
import {
  CommandBus,
  CommandHandler,
  CqrsModule,
  EventBus,
  EventsHandler,
  Query,
  QueryBus,
  QueryHandler,
} from 'bunavel/cqrs';

const apps: Application[] = [];

async function start(root: Parameters<typeof Bunavel.create>[0]): Promise<Application> {
  const app = await Bunavel.create(root);

  apps.push(app);
  await app.init();

  return app;
}

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

describe('early dispatch and scopes', () => {
  test('a dispatch from another provider onModuleInit finds every handler', async () => {
    class Seed {}
    @CommandHandler(Seed)
    class SeedHandler {
      execute() {
        return 'seeded';
      }
    }
    class Starter {
      private readonly bus = inject(CommandBus);
      result: unknown;
      async onModuleInit() {
        this.result = await this.bus.execute(new Seed());
      }
    }
    // Request-scoped and transient providers are never "built" at boot: they don't count
    // as providers still being built.
    @Injectable({ scope: Scope.REQUEST })
    class PerRequest {}
    @Injectable({ scope: Scope.TRANSIENT })
    class PerInjection {}
    class Bubbled {
      readonly r = inject(PerRequest);
    }
    @Module({
      providers: [Starter, SeedHandler, PerRequest, PerInjection, Bubbled],
      exports: [Starter],
    })
    class Feature {}
    // Feature initialises before CqrsModule's explorer: imports come first.
    @Module({ imports: [Feature, CqrsModule.forRoot()] })
    class M {}
    const app = await start(M);

    expect(app.get(Starter).result).toBe('seeded');
  });

  test('a request-scoped handler gets a fresh scope per dispatch, ended afterwards', async () => {
    const destroyed: number[] = [];
    let built = 0;

    @Injectable({ scope: Scope.REQUEST })
    class Unit {
      readonly n = ++built;
      onRequestDestroy() {
        destroyed.push(this.n);
      }
    }
    class Save {}
    @CommandHandler(Save)
    class SaveHandler {
      private readonly unit = inject(Unit); // bubbles: the handler is request-scoped too
      execute() {
        return this.unit.n;
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Unit, SaveHandler] })
    class M {}
    const app = await start(M);
    const bus = app.get(CommandBus);

    expect(await bus.execute(new Save())).toBe(1);
    expect(await bus.execute(new Save())).toBe(2);
    expect(destroyed).toEqual([1, 2]);
  });

  test('a given scope is shared and not ended by the bus; REQUEST is its request', async () => {
    const REQ = { user: 'ann' };

    @Injectable({ scope: Scope.REQUEST })
    class Who {
      readonly req = inject(REQUEST) as unknown as typeof REQ; // the scope's request, not an HTTP Context
    }
    class WhoAmI extends Query<string> {}
    @QueryHandler(WhoAmI)
    class WhoHandler {
      private readonly who = inject(Who);
      execute() {
        return this.who.req.user;
      }
    }
    class Touch {}
    @EventsHandler(Touch)
    class TouchHandler {
      static seen: object[] = [];
      private readonly who = inject(Who);
      handle() {
        TouchHandler.seen.push(this.who);
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Who, WhoHandler, TouchHandler] })
    class M {}
    const app = await start(M);
    const scope = new RequestScope(REQ);

    expect(await app.get(QueryBus).execute(new WhoAmI(), { scope })).toBe('ann');
    await app.get(EventBus).publish(new Touch(), { scope });
    await app.get(EventBus).publish(new Touch(), { scope });
    expect(TouchHandler.seen[0]).toBe(TouchHandler.seen[1]!); // one Who for the scope
    expect(scope.ended).toBe(false);
    await app.get(EventBus).publish(new Touch()); // a fresh scope per dispatch otherwise
    expect(TouchHandler.seen[2]).not.toBe(TouchHandler.seen[0]!);
    expect(() => app.get(WhoHandler)).toThrow(); // it really is request-scoped
  });

  test('a scoped handler that throws still ends its scope', async () => {
    const destroyed: string[] = [];

    @Injectable({ scope: Scope.REQUEST })
    class Tx {
      onRequestDestroy() {
        destroyed.push('tx');
      }
    }
    class Fail {}
    @CommandHandler(Fail)
    class FailHandler {
      readonly tx = inject(Tx);
      async execute() {
        throw new Error('rollback');
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Tx, FailHandler] })
    class M {}
    const app = await start(M);

    await expect(app.get(CommandBus).execute(new Fail())).rejects.toThrow('rollback');
    await Bun.sleep(0);
    expect(destroyed).toEqual(['tx']);
  });

  test('a transient handler gets one instance at boot', async () => {
    class T {}
    @Injectable({ scope: Scope.TRANSIENT })
    @CommandHandler(T)
    class TransientHandler {
      execute() {
        return this;
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [TransientHandler] })
    class M {}
    const app = await start(M);
    const a = await app.get(CommandBus).execute(new T());
    const b = await app.get(CommandBus).execute(new T());

    expect(a).toBe(b);
  });

  test('apps in one process never share handlers', async () => {
    class Ping {}
    let n = 0;

    @CommandHandler(Ping)
    class PingHandler {
      readonly id = ++n;
      execute() {
        return this.id;
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [PingHandler] })
    class M {}
    const a = await start(M);
    const b = await start(M);

    expect(await a.get(CommandBus).execute(new Ping())).toBe(1);
    expect(await b.get(CommandBus).execute(new Ping())).toBe(2);
  });
});
