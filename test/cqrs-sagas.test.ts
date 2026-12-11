import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, inject, type Application } from 'bunavel';
import {
  CommandBus,
  CommandHandler,
  CqrsModule,
  EventBus,
  EventStream,
  Saga,
  type IEvent,
  type Subscribable,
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

/** Lets queued saga work (several promise hops per event) run. */
const settle = async (app: Application) => {
  for (let i = 0; i < 5; i++) {
    await Bun.sleep(0);
    await app.get(EventBus).idle();
  }
};

class OrderPlaced {
  constructor(readonly id: number) {}
}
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

describe('@Saga', () => {
  test('a property saga maps events to commands, dispatched through the CommandBus', async () => {
    class Shipping {
      @Saga()
      paid = (events: EventStream<IEvent>) => events.ofType(OrderPaid).map((e) => new Ship(e.id));
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Shipping, ShipHandler] })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    await bus.publish(new OrderPlaced(1));
    await bus.publish(new OrderPaid(2));
    await bus.publish(new OrderPaid(3));
    await settle(app);
    expect(ShipHandler.shipped).toEqual([2, 3]);
  });

  test('a method saga written as an async generator, with this bound to the instance', async () => {
    class Shipping {
      private readonly prefix = 100;
      @Saga()
      async *paid(events: EventStream<IEvent>) {
        for await (const e of events.ofType(OrderPaid)) {
          if (e.id === 0)
            yield undefined; // nullish values are skipped
          else if (e.id === 1) yield null;
          else yield new Ship(this.prefix + e.id);
        }
      }
    }
    const errors: unknown[] = [];

    @Module({
      imports: [CqrsModule.forRoot({ logger: { error: (_m, e) => void errors.push(e) } })],
      providers: [Shipping, ShipHandler],
    })
    class M {}
    const app = await start(M);

    await app.get(EventBus).publishAll([new OrderPaid(0), new OrderPaid(1), new OrderPaid(2)]);
    await settle(app);
    expect(ShipHandler.shipped).toEqual([102]);
    expect(errors).toEqual([]); // skipped, not dispatched (and refused)
  });

  test('an observable that keeps emitting after unsubscribe() is ignored', async () => {
    let next: ((value: Ship) => void) | undefined;

    class Leaky {
      @Saga()
      s = (): Subscribable<Ship> => ({
        subscribe(observer) {
          next = observer.next;

          return { unsubscribe() {} }; // ignores the unsubscribe
        },
      });
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Leaky, ShipHandler] })
    class M {}
    const app = await start(M);

    next!(new Ship(1));
    await app.close();
    apps.length = 0;
    next!(new Ship(2));
    await Bun.sleep(1);
    expect(ShipHandler.shipped).toEqual([1]);
  });

  test('an observable that completed has ended: later values are ignored', async () => {
    type Observer = Parameters<Subscribable<Ship>['subscribe']>[0];
    let observer: Observer | undefined;
    let unsubscribed = 0;

    class Done {
      @Saga()
      s = (): Subscribable<Ship> => ({
        subscribe(o) {
          observer = o;

          return { unsubscribe: () => void unsubscribed++ };
        },
      });
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Done, ShipHandler] })
    class M {}
    await start(M);
    observer!.next(new Ship(1));
    observer!.complete();
    expect(unsubscribed).toBe(1); // torn down at once
    observer!.next(new Ship(2));
    await Bun.sleep(1);
    expect(ShipHandler.shipped).toEqual([1]);
  });

  test('a stopped saga is no longer pulled', async () => {
    let pulls = 0;

    class Ticker {
      @Saga()
      async *s() {
        for (;;) {
          await Bun.sleep(1);
          pulls++;
          yield undefined;
        }
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Ticker] })
    class M {}
    const app = await start(M);

    await Bun.sleep(10);
    await app.close();
    apps.length = 0;
    const atStop = pulls;

    await Bun.sleep(20);
    expect(pulls).toBeLessThanOrEqual(atStop + 1); // at most the pull already under way
  });

  test('nothing a saga yields after shutdown is dispatched', async () => {
    let yielded = false;

    class Late {
      @Saga()
      async *s() {
        await Bun.sleep(15);
        yielded = true;
        yield new Ship(1);
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Late, ShipHandler] })
    class M {}
    const app = await start(M);

    await app.close();
    apps.length = 0;
    await Bun.sleep(30);
    expect(yielded).toBe(true);
    expect(ShipHandler.shipped).toEqual([]);
  });

  test('events published while a saga is busy are queued, not lost, and stay in order', async () => {
    class Slow {
      @Saga()
      paid = (events: EventStream<IEvent>) =>
        events.ofType(OrderPaid).map(async (e) => {
          await Bun.sleep(2);

          return new Ship(e.id);
        });
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Slow, ShipHandler] })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    for (let i = 1; i <= 5; i++) void bus.publish(new OrderPaid(i));

    for (let i = 0; i < 20 && ShipHandler.shipped.length < 5; i++) await Bun.sleep(5);

    expect(ShipHandler.shipped).toEqual([1, 2, 3, 4, 5]);
  });

  test('a burst of thousands of events reaches the saga complete and in order', async () => {
    const seen: number[] = [];

    class Counter {
      @Saga()
      async *s(events: EventStream<IEvent>) {
        for await (const e of events.ofType(OrderPaid)) {
          seen.push(e.id);

          if (e.id % 1000 === 0) await Bun.sleep(1); // let the queue build up

          yield undefined;
        }
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Counter] })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    for (let i = 1; i <= 5000; i++) void bus.publish(new OrderPaid(i));

    for (let i = 0; i < 200 && seen.length < 5000; i++) await Bun.sleep(2);

    expect(seen.length).toBe(5000);
    expect(seen.every((id, i) => id === i + 1)).toBe(true);
  });

  test('a saga may return an iterable or a subscribable (an RxJS-style Observable)', async () => {
    type Observer = Parameters<Subscribable<unknown>['subscribe']>[0];
    let unsubscribed = 0;

    class Interop {
      @Saga()
      once = () => [new Ship(1), null];

      @Saga()
      observable = (events: EventStream<IEvent>): Subscribable<Ship> => ({
        subscribe(observer: Observer) {
          let active = true;

          void (async () => {
            for await (const e of events.ofType(OrderPaid)) {
              if (!active) break;

              observer.next(new Ship(e.id * 2));
            }
          })();

          return {
            unsubscribe() {
              active = false;
              unsubscribed++;
            },
          };
        },
      });
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Interop, ShipHandler] })
    class M {}
    const app = await start(M);

    await app.get(EventBus).publish(new OrderPaid(5));
    await settle(app);
    expect(ShipHandler.shipped.toSorted()).toEqual([1, 10]);
    await app.close();
    apps.length = 0;
    expect(unsubscribed).toBe(1);
  });

  test('sagas see events published from onModuleInit hooks, and inherited sagas run', async () => {
    class Base {
      @Saga()
      paid = (events: EventStream<IEvent>) => events.ofType(OrderPaid).map((e) => new Ship(e.id));
    }
    class Derived extends Base {}
    class Boot {
      private readonly bus = inject(EventBus);
      async onModuleInit() {
        await this.bus.publish(new OrderPaid(9));
      }
    }
    @Module({ providers: [Boot] })
    class Early {}
    @Module({ imports: [Early, CqrsModule.forRoot()], providers: [Derived, ShipHandler] })
    class M {}
    const app = await start(M);

    await settle(app);
    expect(ShipHandler.shipped).toEqual([9]);
  });

  test('on shutdown sagas stop: their streams end and later events are ignored', async () => {
    let ended = false;

    class S {
      @Saga()
      async *s(events: EventStream<IEvent>) {
        for await (const e of events.ofType(OrderPaid)) yield new Ship(e.id);

        ended = true;
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [S, ShipHandler] })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);
    const commands = app.get(CommandBus);

    await app.close();
    apps.length = 0;
    await Bun.sleep(0);
    expect(ended).toBe(true);
    await bus.publish(new OrderPaid(1));
    await Bun.sleep(1);
    expect(ShipHandler.shipped).toEqual([]);
    expect(commands).toBeInstanceOf(CommandBus);
  });
});
