import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Injectable,
  InjectionToken,
  Module,
  Scope,
  inject,
  type Application,
} from 'bunavel';
import {
  CommandBus,
  CommandHandler,
  CqrsModule,
  DuplicateHandlerError,
  EventBus,
  EventsHandler,
  QueryHandler,
  Saga,
  type EventStream,
} from 'bunavel/cqrs';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

describe('boot errors', () => {
  test('two handlers for one command fail boot, naming both and their modules', async () => {
    class Dup {}
    @CommandHandler(Dup)
    class First {
      execute() {}
    }
    @CommandHandler(Dup)
    class Second {
      execute() {}
    }
    @Module({ providers: [Second] })
    class Other {}
    @Module({ imports: [CqrsModule.forRoot(), Other], providers: [First] })
    class M {}

    const error = await Bunavel.create(M).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DuplicateHandlerError);
    expect((error as Error).message).toContain('Command Dup has more than one handler');
    expect((error as Error).message).toContain('Second.execute (in Other)');
    expect((error as Error).message).toContain('First.execute (in M)');
  });

  test('two handlers for one query fail boot too', async () => {
    class Q {}
    @QueryHandler(Q)
    class A {
      execute() {}
    }
    @QueryHandler(Q)
    class B {
      execute() {}
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [A, B] })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow('Query Q has more than one handler');
  });

  test('decorators check their arguments and the handler method', () => {
    class C {}
    expect(() => {
      // @ts-expect-error no execute() method
      @CommandHandler(C)
      class NoExecute {}
      void NoExecute;
    }).toThrow('the class needs an execute() method');
    expect(() => {
      // @ts-expect-error no handle() method
      @EventsHandler(C)
      class NoHandle {}
      void NoHandle;
    }).toThrow('needs a handle() method');
    expect(() => EventsHandler()).not.toThrow(); // the factory is fine; applying it isn't
    expect(() => {
      @EventsHandler()
      class Empty {
        handle() {}
      }
      void Empty;
    }).toThrow('@EventsHandler() needs at least one class');
    expect(() => {
      @QueryHandler('Q' as unknown as typeof C)
      class Bad {
        execute() {}
      }
      void Bad;
    }).toThrow('@QueryHandler() takes classes, got string');
  });

  test('invalid shutdownTimeout is refused', async () => {
    @Module({ imports: [CqrsModule.forRoot({ shutdownTimeout: -1 })] })
    class M {}
    const app = Bunavel.create(M);

    await expect(app).rejects.toThrow('shutdownTimeout must be a number >= 0');
  });
});

describe('boot errors stick', () => {
  class Dup {}
  @CommandHandler(Dup)
  class First {
    execute() {}
  }
  @CommandHandler(Dup)
  class Second {
    execute() {}
  }
  class Other {}

  test('a duplicate found by an early dispatch that is caught still fails boot', async () => {
    let caught: unknown;

    class Early {
      private readonly bus = inject(CommandBus);
      async onModuleInit() {
        caught = await this.bus.execute(new Other()).catch((e: unknown) => e);
      }
    }
    @Module({ providers: [Early] })
    class EarlyModule {}
    @Module({ imports: [EarlyModule, CqrsModule.forRoot()], providers: [First, Second] })
    class M {}
    const bootError = await Bunavel.create(M).catch((e: unknown) => e);

    expect(bootError).toBe(caught); // the first error, not a second attempt's
    expect((bootError as Error).message).toContain(
      'First.execute (in M) and Second.execute (in M)',
    );
  });

  test('a different root cause swallowed early is the boot error, not a bogus duplicate', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class ScopedSaga {
      @Saga()
      s = (events: EventStream) => events.map(() => undefined);
    }
    let caught: unknown;

    class Early {
      private readonly bus = inject(CommandBus);
      async onModuleInit() {
        caught = await this.bus.execute(new Dup()).catch((e: unknown) => e);
      }
    }
    @Module({ providers: [Early] })
    class EarlyModule {}
    @Module({ imports: [EarlyModule, CqrsModule.forRoot()], providers: [First, ScopedSaga] })
    class M {}
    const bootError = await Bunavel.create(M).catch((e: unknown) => e);

    expect(bootError).toBe(caught);
    expect((bootError as Error).message).toContain('@Saga on ScopedSaga.s, but ScopedSaga is');
    expect(bootError).not.toBeInstanceOf(DuplicateHandlerError);
  });

  test('an early publish that swallows the error does not hide it either', async () => {
    class Early {
      private readonly bus = inject(EventBus);
      onModuleInit() {
        try {
          void this.bus.publish(new Other());
        } catch {
          // swallowed on purpose
        }
      }
    }
    @Module({ providers: [Early] })
    class EarlyModule {}
    @Module({ imports: [EarlyModule, CqrsModule.forRoot()], providers: [First, Second] })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow('Command Dup has more than one handler');
  });

  test('every later dispatch rethrows the boot error', async () => {
    let bus: CommandBus | undefined;

    class Grab {
      constructor() {
        bus = inject(CommandBus);
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Grab, First, Second] })
    class M {}
    const bootError = await Bunavel.create(M).catch((e: unknown) => e);

    expect(bootError).toBeInstanceOf(DuplicateHandlerError);
    // The same error, not a new attempt over a half-filled registry.
    expect(await bus!.execute(new Other()).catch((e: unknown) => e)).toBe(bootError);
  });

  test('a dispatch from a constructor is refused; handlers built later still register', async () => {
    let early: unknown;

    class Ctor {
      constructor() {
        early = inject(CommandBus)
          .execute(new Dup())
          .catch((e: unknown) => e);
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Ctor, First] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    expect(((await early) as Error).message).toContain(
      'dispatched while providers are still being built',
    );
    expect(await app.get(CommandBus).execute(new Dup())).toBeUndefined();
  });

  test('the refusal holds even before the CQRS providers finished building', async () => {
    let published: unknown;
    let executed: unknown;

    class Ctor {
      constructor() {
        try {
          void inject(EventBus).publish(new Other());
        } catch (e) {
          published = e;
        }

        executed = inject(CommandBus)
          .execute(new Dup())
          .catch((e: unknown) => e);
      }
    }
    @Module({ providers: [Ctor] })
    class Early {}
    // Early's provider is built before the explorer exists.
    @Module({ imports: [Early, CqrsModule.forRoot()], providers: [First] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    expect((published as Error).message).toContain('still being built');
    expect(((await executed) as Error).message).toContain('still being built');
  });

  test('a provider factory dispatching, even after an await, is refused', async () => {
    const SYNC = new InjectionToken<{ result: Promise<unknown> }>('SYNC');
    const ASYNC = new InjectionToken<unknown>('ASYNC');
    const SLOW = new InjectionToken<object>('SLOW');

    @Module({
      imports: [CqrsModule.forRoot()],
      providers: [
        {
          provide: SYNC,
          inject: [CommandBus],
          useFactory: (bus: CommandBus) => ({
            result: bus.execute(new Dup()).catch((e: unknown) => e),
          }),
        },
        {
          provide: ASYNC,
          inject: [CommandBus],
          useFactory: async (bus: CommandBus) => {
            await Bun.sleep(1);

            return bus.execute(new Dup()).catch((e: unknown) => e);
          },
        },
        // A handler still being built while the other factory dispatches.
        {
          provide: SLOW,
          useFactory: async () => {
            await Bun.sleep(20);

            return new First();
          },
        },
      ],
    })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    expect(((await app.get(SYNC).result) as Error).message).toContain('still being built');
    expect((app.get(ASYNC) as Error).message).toContain('still being built');
    expect(await app.get(CommandBus).execute(new Dup())).toBeUndefined(); // found after boot
  });

  test('CqrsModule imported without forRoot() names the fix', async () => {
    class Svc {
      readonly bus = inject(CommandBus);
    }
    @Module({ imports: [CqrsModule], providers: [Svc] })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow(
      'CqrsModule was imported without forRoot(): use imports: [CqrsModule.forRoot()]',
    );
  });

  test('a plain import next to forRoot() elsewhere is fine (forRoot is global)', async () => {
    @Module({ imports: [CqrsModule], providers: [First] })
    class Feature {}
    @Module({ imports: [CqrsModule.forRoot(), Feature] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    expect(await app.get(CommandBus).execute(new Dup())).toBeUndefined();
  });

  test('sagaQueueWarnAt is validated', async () => {
    @Module({ imports: [CqrsModule.forRoot({ sagaQueueWarnAt: 0 })] })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow('sagaQueueWarnAt must be a number >= 1');
    @EventsHandler(Other)
    class Unused {
      handle() {}
    }
    void Unused;
    void QueryHandler;
  });
});
