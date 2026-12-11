import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, Scope, inject, type Application } from 'bunavel';
import {
  CommandBus,
  CommandHandler,
  CqrsModule,
  EventBus,
  EventsHandler,
  Saga,
  type EventStream,
} from 'bunavel/cqrs';
import { Test } from 'bunavel/testing';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

class Ping {}
class Pinged {}

@CommandHandler(Ping)
class PingHandler {
  execute() {
    return 'real';
  }
}

@EventsHandler(Pinged)
class PingedHandler {
  static seen: string[] = [];
  handle() {
    PingedHandler.seen.push('real');
  }
}

@Module({ imports: [CqrsModule.forRoot()], providers: [PingHandler, PingedHandler] })
class AppModule {}

describe('overridden and mocked handlers keep their registration', () => {
  test('overrideProvider(Handler).useValue(mock)', async () => {
    const app = await Test.createTestingModule(AppModule)
      .overrideProvider(PingHandler)
      .useValue({ execute: () => 'mock' })
      .overrideProvider(PingedHandler)
      .useValue({ handle: () => void PingedHandler.seen.push('mock') })
      .compile();

    apps.push(app);
    expect(await app.get(CommandBus).execute(new Ping())).toBe('mock');
    PingedHandler.seen = [];
    await app.get(EventBus).publish(new Pinged());
    expect(PingedHandler.seen).toEqual(['mock']);
  });

  test('overrideProvider(Handler).useClass(UndecoratedFake)', async () => {
    class Fake {
      execute() {
        return 'fake';
      }
    }
    const app = await Test.createTestingModule(AppModule)
      .overrideProvider(PingHandler)
      .useClass(Fake)
      .compile();

    apps.push(app);
    expect(await app.get(CommandBus).execute(new Ping())).toBe('fake');
  });

  test('a request-scoped factory for a decorated token is registered (and built per dispatch)', async () => {
    let built = 0;

    @Module({
      imports: [CqrsModule.forRoot()],
      providers: [
        {
          provide: PingHandler,
          scope: Scope.REQUEST,
          useFactory: () => {
            built++;

            return { execute: () => `scoped ${built}` };
          },
        },
      ],
    })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    expect(await app.get(CommandBus).execute(new Ping())).toBe('scoped 1');
    expect(await app.get(CommandBus).execute(new Ping())).toBe('scoped 2');
  });

  test('a replacement without the handler method fails boot, naming the handler', async () => {
    const error = await Test.createTestingModule(AppModule)
      .overrideProvider(PingHandler)
      .useValue({ run: () => 'wrong' } as never)
      .compile()
      .catch((e: unknown) => e);

    expect((error as Error).message).toContain(
      'PingHandler is a handler, but the instance provided for it has no execute() method',
    );
    const eventError = await Test.createTestingModule(AppModule)
      .overrideProvider(PingedHandler)
      .useValue({} as never)
      .compile()
      .catch((e: unknown) => e);

    expect((eventError as Error).message).toContain('has no handle() method');
  });

  test('a saga class overridden by a value keeps its sagas when the value has them', async () => {
    class Sagas {
      @Saga()
      s = (events: EventStream): EventStream<Ping | undefined> =>
        events.ofType(Pinged).map(() => new Ping());
    }
    const calls: string[] = [];

    @Module({ imports: [CqrsModule.forRoot()], providers: [Sagas, PingHandler] })
    class M {}
    const app = await Test.createTestingModule(M)
      .overrideProvider(Sagas)
      .useValue({
        s: (events: EventStream) =>
          events.tap(() => void calls.push('mock saga')).map(() => undefined),
      })
      .compile();

    apps.push(app);
    await app.get(EventBus).publish(new Pinged());
    await app.get(EventBus).idle();
    expect(calls).toEqual(['mock saga']);
  });
});

describe('a class registers once', () => {
  test('an event handler class listed in two modules runs once', async () => {
    let n = 0;

    @EventsHandler(Pinged)
    class Counter {
      handle() {
        n++;
      }
    }
    @Module({ providers: [Counter] })
    class A {}
    @Module({ providers: [Counter] })
    class B {}
    @Module({ imports: [CqrsModule.forRoot(), A, B] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    await app.get(EventBus).publish(new Pinged());
    expect(n).toBe(1);
  });

  test('a command handler class listed in two modules is not a duplicate', async () => {
    @Module({ providers: [PingHandler] })
    class A {}
    @Module({ imports: [CqrsModule.forRoot(), A], providers: [PingHandler] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    expect(await app.get(CommandBus).execute(new Ping())).toBe('real');
  });

  test('an injected handler class shares the registered instance', async () => {
    class UsesHandler {
      readonly handler = inject(PingHandler);
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [PingHandler, UsesHandler] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    expect(app.get(UsesHandler).handler).toBe(app.get(PingHandler));
  });
});
