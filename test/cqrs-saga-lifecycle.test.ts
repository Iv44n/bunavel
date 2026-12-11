import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, type Application } from 'bunavel';
import {
  CommandHandler,
  CqrsModule,
  EventBus,
  Saga,
  type CqrsLogger,
  type EventStream,
  type Subscribable,
} from 'bunavel/cqrs';

const apps: Application[] = [];

async function start(root: Parameters<typeof Bunavel.create>[0]): Promise<Application> {
  const app = await Bunavel.create(root);

  apps.push(app);

  return app;
}

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

function captureLogger() {
  const errors: string[] = [];
  const warnings: string[] = [];
  const logger: CqrsLogger = {
    error: (message) => void errors.push(message),
    warn: (message) => void warnings.push(message),
  };

  return { logger, errors, warnings };
}

/** Resolves with 'idle' if idle() settles within `ms`, else 'pending'. */
const idleWithin = (bus: EventBus, ms: number) =>
  Promise.race([bus.idle().then(() => 'idle'), Bun.sleep(ms).then(() => 'pending')]);

class Paid {
  constructor(readonly id: number) {}
}
class Ship {
  constructor(readonly id: number) {}
}

@CommandHandler(Ship)
class SlowShip {
  static done: number[] = [];
  async execute(command: Ship) {
    await Bun.sleep(20);
    SlowShip.done.push(command.id);
  }
}
afterEach(() => {
  SlowShip.done = [];
});

describe('saga lifecycle', () => {
  class Shipping {
    @Saga()
    s = (events: EventStream) => events.ofType(Paid).map((e) => new Ship(e.id));
  }

  test('idle() waits for the commands a saga dispatched', async () => {
    @Module({ imports: [CqrsModule.forRoot()], providers: [Shipping, SlowShip] })
    class M {}
    const app = await start(M);

    await app.get(EventBus).publish(new Paid(1));
    await app.get(EventBus).idle();
    expect(SlowShip.done).toEqual([1]);
  });

  test('shutdown waits for the commands a saga dispatched', async () => {
    @Module({ imports: [CqrsModule.forRoot()], providers: [Shipping, SlowShip] })
    class M {}
    const app = await start(M);

    await app.get(EventBus).publish(new Paid(2));
    await Bun.sleep(1); // the saga dispatched; the command is running
    await app.close();
    apps.length = 0;
    expect(SlowShip.done).toEqual([2]);
  });

  test('a saga that left its loop but lives on is not busy', async () => {
    const { logger, warnings } = captureLogger();

    class Leaves {
      @Saga()
      async *s(events: EventStream) {
        for await (const _ of events) break; // takes one event, leaves the loop

        await new Promise(() => {}); // and never reads again
        yield undefined;
      }
    }
    @Module({ imports: [CqrsModule.forRoot({ logger })], providers: [Leaves] })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    await bus.publish(new Paid(1));
    expect(await idleWithin(bus, 50)).toBe('idle'); // the taken event no longer counts
    expect(warnings).toEqual([]);
  });

  test('stopping ends every pending next() call', async () => {
    const results: unknown[] = [];

    class Eager {
      @Saga()
      s = (events: EventStream): Subscribable<Ship> => ({
        subscribe: () => {
          const it = events[Symbol.asyncIterator]();

          void it.next().then((r) => results.push(r.done));
          void it.next().then((r) => results.push(r.done));

          return { unsubscribe() {} };
        },
      });
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Eager] })
    class M {}
    const app = await start(M);

    await app.close();
    apps.length = 0;
    await Bun.sleep(0);
    expect(results).toEqual([true, true]);
  });

  test('an observable completing inside subscribe() is torn down at once', async () => {
    let unsubscribed = 0;

    class Instant {
      @Saga()
      s = (): Subscribable<Ship> => ({
        subscribe(observer) {
          observer.complete();

          return { unsubscribe: () => void unsubscribed++ };
        },
      });
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Instant] })
    class M {}
    await start(M);
    expect(unsubscribed).toBe(1);
  });

  test('a saga completing with its stream still open ends: nothing held, nothing to wait for', async () => {
    const { logger, warnings } = captureLogger();

    class Peek {
      @Saga()
      async *s(events: EventStream) {
        const it = events[Symbol.asyncIterator]();

        await it.next(); // reads one event and returns without closing the iterator
        yield undefined;
      }
    }
    @Module({
      imports: [CqrsModule.forRoot({ logger, sagaQueueWarnAt: 3 })],
      providers: [Peek],
    })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    await bus.publish(new Paid(1));
    await Bun.sleep(1);

    for (let i = 0; i < 20; i++) void bus.publish(new Paid(i));

    expect(await idleWithin(bus, 50)).toBe('idle');
    expect(warnings).toEqual([]);
  });

  test('a saga that failed before taking any event holds nothing afterwards', async () => {
    const { logger, warnings } = captureLogger();

    class Broken {
      @Saga()
      async *s(_events: EventStream): AsyncGenerator<Ship> {
        await Bun.sleep(1);

        if (Date.now() > 0) throw new Error('broken');

        yield new Ship(0);
      }
    }
    @Module({
      imports: [CqrsModule.forRoot({ logger, sagaQueueWarnAt: 3 })],
      providers: [Broken],
    })
    class M {}
    const app = await start(M);

    await Bun.sleep(5);
    const bus = app.get(EventBus);

    for (let i = 0; i < 20; i++) void bus.publish(new Paid(i));

    expect(await idleWithin(bus, 50)).toBe('idle');
    expect(warnings).toEqual([]);
  });

  test('a saga whose restart throws ends and holds nothing', async () => {
    const { logger, warnings, errors } = captureLogger();
    let runs = 0;

    class OneShot {
      @Saga()
      s = (events: EventStream) => {
        if (++runs > 1) throw new Error('cannot restart');

        return events.map(() => {
          throw new Error('first event fails');
        });
      };
    }
    @Module({
      imports: [CqrsModule.forRoot({ logger, sagaQueueWarnAt: 3 })],
      providers: [OneShot],
    })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    await bus.publish(new Paid(0));
    await Bun.sleep(1);

    for (let i = 0; i < 20; i++) void bus.publish(new Paid(i));

    expect(await idleWithin(bus, 50)).toBe('idle');
    expect(runs).toBe(2);
    expect(errors.length).toBe(2); // the failure, then the failed restart
    expect(warnings).toEqual([]);
  });
});
