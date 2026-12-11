import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Injectable, Module, Scope, inject, type Application } from 'bunavel';
import {
  CommandHandler,
  CqrsModule,
  EventBus,
  EventStream,
  Saga,
  UnhandledExceptionBus,
  type CqrsLogger,
  type IEvent,
  type Subscribable,
  type UnhandledExceptionInfo,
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

function captureLogger() {
  const errors: Array<{ message: string; error: unknown }> = [];
  const logger: CqrsLogger = { error: (message, error) => errors.push({ message, error }) };

  return { logger, errors };
}

/** Lets queued saga work (several promise hops per event) run. */
const settle = async (app: Application) => {
  for (let i = 0; i < 5; i++) {
    await Bun.sleep(0);
    await app.get(EventBus).idle();
  }
};

class OrderPaid {
  constructor(readonly id: number) {}
}
class Ship {
  constructor(readonly id: number) {}
}

/** Records every Ship command. */
@CommandHandler(Ship)
class ShipHandler {
  static shipped: number[] = [];
  execute(command: Ship) {
    ShipHandler.shipped.push(command.id);
  }
}
afterEach(() => {
  ShipHandler.shipped = [];
});

describe('@Saga failures', () => {
  test('a failing saga command goes to the UnhandledExceptionBus; the saga continues', async () => {
    class Explode {
      constructor(readonly id: number) {}
    }
    @CommandHandler(Explode)
    class ExplodeHandler {
      execute(c: Explode) {
        if (c.id === 1) throw new Error('boom');
      }
    }
    class Unknown {}
    class S {
      @Saga()
      paid = (events: EventStream<IEvent>) =>
        events.ofType(OrderPaid).map((e) => (e.id === 3 ? new Unknown() : new Explode(e.id)));
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [S, ExplodeHandler] })
    class M {}
    const app = await start(M);
    const infos: UnhandledExceptionInfo[] = [];

    app.get(UnhandledExceptionBus).subscribe((i) => void infos.push(i));
    await app.get(EventBus).publishAll([new OrderPaid(1), new OrderPaid(2), new OrderPaid(3)]);
    await settle(app);
    expect(infos.map((i) => [i.source, i.handler, (i.exception as Error).message])).toEqual([
      ['saga-command', 'S.paid', 'boom'],
      ['saga-command', 'S.paid', expect.stringContaining('No handler for command Unknown')],
    ]);
    expect(infos[0]!.cause).toBeInstanceOf(Explode);
  });

  test('a saga whose stream throws is reported and restarted with the events behind', async () => {
    let runs = 0;

    class Flaky {
      @Saga()
      paid = (events: EventStream<IEvent>) => {
        runs++;

        return events.ofType(OrderPaid).map((e) => {
          if (e.id === 2) throw new Error('bad event');

          return new Ship(e.id);
        });
      };
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Flaky, ShipHandler] })
    class M {}
    const app = await start(M);
    const infos: UnhandledExceptionInfo[] = [];

    app.get(UnhandledExceptionBus).subscribe((i) => void infos.push(i));
    // Published together: 3 and 4 wait in the queue while 2 fails.
    await app.get(EventBus).publishAll([1, 2, 3, 4].map((n) => new OrderPaid(n)));
    await settle(app);
    expect(ShipHandler.shipped).toEqual([1, 3, 4]);
    expect(runs).toBe(2);
    expect(infos).toHaveLength(1);
    expect(infos[0]).toMatchObject({ source: 'saga', handler: 'Flaky.paid', cause: undefined });
    expect((infos[0]!.exception as Error).message).toBe('bad event');
  });

  test('a saga that fails before taking any event is stopped, not restarted in a loop', async () => {
    let runs = 0;

    class Broken {
      @Saga()
      async *paid(_events: EventStream<IEvent>): AsyncGenerator<Ship> {
        runs++;

        if (runs > 0) throw new Error('broken at start');

        yield new Ship(0);
      }
    }
    // It fails during boot, before anyone could subscribe: the logger gets it.
    const { logger, errors } = captureLogger();

    @Module({ imports: [CqrsModule.forRoot({ logger })], providers: [Broken] })
    class M {}
    const app = await start(M);

    await settle(app);
    expect(runs).toBe(1);
    expect(errors.map((e) => e.message)).toEqual([
      'unhandled exception in Broken.paid (saga)',
      'unhandled exception in Broken.paid (saga)',
    ]);
    expect(errors.map((e) => (e.error as Error).message)).toEqual([
      'broken at start',
      '@Saga Broken.paid stopped: it failed before taking any event',
    ]);
  });

  test('an observable error restarts the saga too', async () => {
    let subscriptions = 0;

    class Obs {
      @Saga()
      s = (events: EventStream<IEvent>): Subscribable<Ship> => ({
        subscribe(observer) {
          subscriptions++;

          void (async () => {
            for await (const e of events.ofType(OrderPaid)) {
              if (e.id === 1) return observer.error(new Error('obs fail'));

              observer.next(new Ship(e.id));
            }
          })();

          return { unsubscribe() {} };
        },
      });
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Obs, ShipHandler] })
    class M {}
    const app = await start(M);
    const infos: UnhandledExceptionInfo[] = [];

    app.get(UnhandledExceptionBus).subscribe((i) => void infos.push(i));
    await app.get(EventBus).publishAll([new OrderPaid(1), new OrderPaid(2)]);
    await settle(app);
    expect(subscriptions).toBe(2);
    expect(ShipHandler.shipped).toEqual([2]);
    expect(infos.map((i) => (i.exception as Error).message)).toEqual(['obs fail']);
  });

  test("a failed run's observer is ignored once the saga has restarted", async () => {
    type Observer = Parameters<Subscribable<Ship>['subscribe']>[0];
    const observers: Observer[] = [];

    class Obs {
      @Saga()
      s = (events: EventStream<IEvent>): Subscribable<Ship> => ({
        subscribe(observer) {
          observers.push(observer);

          void (async () => {
            for await (const e of events.ofType(OrderPaid)) {
              if (e.id === 1) return observer.error(new Error('first run fails'));

              observer.next(new Ship(e.id));
            }
          })();

          return { unsubscribe() {} };
        },
      });
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Obs, ShipHandler] })
    class M {}
    const app = await start(M);
    const infos: UnhandledExceptionInfo[] = [];

    app.get(UnhandledExceptionBus).subscribe((i) => void infos.push(i));
    await app.get(EventBus).publish(new OrderPaid(1));
    await settle(app);
    expect(observers).toHaveLength(2);
    // The stale observer of the failed run keeps calling: nothing happens.
    observers[0]!.next(new Ship(99));
    observers[0]!.error(new Error('stale'));
    await settle(app);
    expect(ShipHandler.shipped).toEqual([]);
    expect(observers).toHaveLength(2); // no second restart
    expect(infos.map((i) => (i.exception as Error).message)).toEqual(['first run fails']);
    await app.get(EventBus).publish(new OrderPaid(2));
    await settle(app);
    expect(ShipHandler.shipped).toEqual([2]); // the live run still works
  });

  test('an observable that fails inside subscribe() is reported once and stopped', async () => {
    let subscriptions = 0;

    class Instant {
      @Saga()
      s = (): Subscribable<Ship> => ({
        subscribe(observer) {
          subscriptions++;
          observer.error(new Error('instant'));

          return { unsubscribe() {} };
        },
      });
    }
    const { logger, errors } = captureLogger();

    @Module({ imports: [CqrsModule.forRoot({ logger })], providers: [Instant] })
    class M {}
    const app = await start(M);

    await app.get(EventBus).publish(new OrderPaid(1));
    await settle(app);
    expect(subscriptions).toBe(1);
    expect(errors.map((e) => (e.error as Error).message)).toEqual([
      'instant',
      '@Saga Instant.s stopped: it failed before taking any event',
    ]);
  });

  test('iterating the saga stream twice at once is refused', async () => {
    class Twice {
      @Saga()
      s = (events: EventStream<IEvent>) => {
        const first = events[Symbol.asyncIterator]();

        void first;

        return events;
      };
    }
    const { logger, errors } = captureLogger();

    @Module({ imports: [CqrsModule.forRoot({ logger })], providers: [Twice] })
    class M {}
    const app = await start(M);

    await settle(app);
    expect((errors[0]!.error as Error).message).toContain('iterated only once at a time');
  });

  test('a saga returning something unusable, or throwing, fails boot', async () => {
    class Bad {
      @Saga()
      s = (() => 42) as never;
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Bad] })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow(
      '@Saga Bad.s must return an async iterable (an EventStream, an async generator), an iterable or a subscribable, got number',
    );

    class Throws {
      @Saga()
      s = (): never => {
        throw new Error('saga setup failed');
      };
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Throws] })
    class N {}
    await expect(Bunavel.create(N)).rejects.toThrow('saga setup failed');
  });

  test('a saga on a request-scoped or transient-bubbled class fails boot, naming the chain', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class Ctx {}
    class Scoped {
      readonly ctx = inject(Ctx);
      @Saga()
      s = (events: EventStream<IEvent>) => events;
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Ctx, Scoped] })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow(
      '@Saga on Scoped.s, but Scoped is request-scoped (it injects Ctx)',
    );
  });

  test('@Saga refuses static and private members; a non-function value fails boot', async () => {
    expect(() => {
      class S {
        @Saga()
        static s = (events: EventStream<IEvent>) => events;
      }
      void S;
    }).toThrow("@Saga can't be used on static member s");
    expect(() => {
      class S {
        @Saga()
        #s = (events: EventStream<IEvent>) => events;
        use() {
          return this.#s;
        }
      }
      void S;
    }).toThrow("@Saga can't be used on private member #s");

    class Later {
      @Saga()
      s = undefined as never;
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Later] })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow('@Saga Later.s must be a function');
  });
});
