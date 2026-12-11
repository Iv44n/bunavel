import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, inject, type Application } from 'bunavel';
import {
  CommandHandler,
  CqrsModule,
  EventBus,
  EventsHandler,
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

class Paid {
  constructor(readonly id: number) {}
}
class Refunded {
  constructor(readonly id: number) {}
}
class Ship {
  constructor(readonly id: number) {}
}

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

/** A saga taking `ms` per event. */
const slowSaga = (ms: number) =>
  class Slow {
    @Saga()
    s = (events: EventStream) =>
      events.ofType(Paid).map(async (e) => {
        await Bun.sleep(ms);

        return new Ship(e.id);
      });
  };

describe('saga queues', () => {
  test('sagas get an event before its handlers, so they see events in causal order', async () => {
    const seen: string[] = [];

    @EventsHandler(Paid)
    class Refund {
      private readonly bus = inject(EventBus);
      handle(e: Paid) {
        void this.bus.publish(new Refunded(e.id)); // published while Paid is handled
      }
    }
    class Watch {
      @Saga()
      s = (events: EventStream) =>
        events.tap((e) => void seen.push(e.constructor.name)).map(() => undefined);
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Refund, Watch] })
    class M {}
    const app = await start(M);

    await app.get(EventBus).publish(new Paid(1));
    await app.get(EventBus).idle();
    expect(seen).toEqual(['Paid', 'Refunded']);
  });

  test('a long queue logs a warning once per crossing of sagaQueueWarnAt', async () => {
    const { logger, warnings } = captureLogger();

    @Module({
      imports: [CqrsModule.forRoot({ logger, sagaQueueWarnAt: 5 })],
      providers: [slowSaga(0), ShipHandler],
    })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    for (let i = 0; i < 20; i++) void bus.publish(new Paid(i));

    expect(warnings).toEqual([
      '@Saga Slow.s has 5 events waiting: it takes them slower than they are published',
    ]);
    await bus.idle();

    for (let i = 0; i < 20; i++) void bus.publish(new Paid(i));

    expect(warnings).toHaveLength(2); // drained in between: warned again
    await bus.idle();
  });

  test('a logger without warn() gets warnings through error()', async () => {
    const errors: string[] = [];

    @Module({
      imports: [
        CqrsModule.forRoot({ logger: { error: (m) => void errors.push(m) }, sagaQueueWarnAt: 2 }),
      ],
      providers: [slowSaga(0), ShipHandler],
    })
    class M {}
    const app = await start(M);

    for (let i = 0; i < 3; i++) void app.get(EventBus).publish(new Paid(i));

    expect(errors[0]).toContain('has 2 events waiting');
    await app.get(EventBus).idle();
  });

  test('a saga that finished holds nothing and is forgotten', async () => {
    const { logger, warnings } = captureLogger();
    let ended = false;

    class Once {
      @Saga()
      async *s(events: EventStream) {
        for await (const e of events.ofType(Paid)) {
          yield new Ship(e.id);
          break;
        }

        ended = true;
      }
    }
    @Module({
      imports: [CqrsModule.forRoot({ logger, sagaQueueWarnAt: 3 })],
      providers: [Once, ShipHandler],
    })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    await bus.publish(new Paid(1));
    await bus.idle();
    await Bun.sleep(0); // its loop sees the generator finish
    expect(ended).toBe(true);

    for (let i = 0; i < 50; i++) void bus.publish(new Paid(i));

    await bus.idle(); // nothing to wait for
    expect(warnings).toEqual([]);
    expect(ShipHandler.shipped).toEqual([1]);
  });

  test('a saga that finishes at once holds nothing', async () => {
    const { logger, warnings } = captureLogger();

    class Seed {
      @Saga()
      seed = () => [new Ship(7)];
    }
    @Module({
      imports: [CqrsModule.forRoot({ logger, sagaQueueWarnAt: 3 })],
      providers: [Seed, ShipHandler],
    })
    class M {}
    const app = await start(M);

    await Bun.sleep(0);
    const bus = app.get(EventBus);

    for (let i = 0; i < 50; i++) void bus.publish(new Paid(i));

    await bus.idle(); // ended: nothing held, nothing to wait for
    expect(warnings).toEqual([]);
    expect(ShipHandler.shipped).toEqual([7]);
  });

  test('a saga that never reads holds sagaQueueWarnAt events, then drops with one warning', async () => {
    const { logger, warnings, errors } = captureLogger();
    let unsubscribed = 0;

    class NoRead {
      @Saga()
      quiet = (): Subscribable<Ship> => ({
        subscribe: () => ({ unsubscribe: () => void unsubscribed++ }), // never reads, never ends
      });
    }
    @Module({
      imports: [CqrsModule.forRoot({ logger, sagaQueueWarnAt: 3, shutdownTimeout: 20 })],
      providers: [NoRead],
    })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    for (let i = 0; i < 50; i++) void bus.publish(new Paid(i));

    expect(warnings).toEqual([
      "@Saga NoRead.quiet isn't reading its event stream and already holds 3 events: " +
        'dropping events until it reads (this is logged once)',
    ]);
    // Held events are pending: idle() waits for them (without spinning: timers still run).
    const raced = await Promise.race([
      bus.idle().then(() => 'idle'),
      Bun.sleep(10).then(() => 'timer'),
    ]);

    expect(raced).toBe('timer');
    const t = performance.now();

    await app.close(); // it never read: shutdown doesn't wait for it
    apps.length = 0;
    expect(performance.now() - t).toBeLessThan(15);
    expect(errors).toEqual([]);
    expect(unsubscribed).toBe(1);
  });

  test('async setup: events published before the saga reads are held for it', async () => {
    const got: number[] = [];

    class Slow {
      @Saga()
      async *s(events: EventStream) {
        await Bun.sleep(5); // load config, connect...

        for await (const e of events.ofType(Paid)) {
          got.push(e.id);
          yield undefined;
        }
      }
    }
    class Boot {
      private readonly bus = inject(EventBus);
      onApplicationBootstrap() {
        void this.bus.publish(new Paid(-1));
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Slow, Boot] })
    class M {}
    const app = await start(M);

    await app.init();
    const bus = app.get(EventBus);

    void bus.publish(new Paid(0));
    await Bun.sleep(1);
    void bus.publish(new Paid(1));
    await bus.idle(); // waits for the held events: resolves once the saga took them
    expect(got).toEqual([-1, 0, 1]);
  });

  test('a restart whose setup is async keeps the queue', async () => {
    const got: number[] = [];
    const { logger } = captureLogger();
    let runs = 0;

    class Flaky {
      @Saga()
      async *s(events: EventStream) {
        runs++;
        await Bun.sleep(3);

        for await (const e of events.ofType(Paid)) {
          if (e.id === 2 && runs === 1) throw new Error('boom');

          got.push(e.id);
          yield undefined;
        }
      }
    }
    @Module({ imports: [CqrsModule.forRoot({ logger })], providers: [Flaky] })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    for (let i = 0; i < 6; i++) void bus.publish(new Paid(i));

    await bus.idle();
    await Bun.sleep(10);
    await bus.idle();
    expect(runs).toBe(2);
    expect(got).toEqual([0, 1, 3, 4, 5]); // only the event in flight (2) is lost
  });

  test('a gap between two loops holds the events for the second', async () => {
    const got: string[] = [];

    class TwoLoops {
      @Saga()
      async *s(events: EventStream) {
        for await (const e of events.ofType(Paid)) {
          got.push(`first:${e.id}`);
          break;
        }

        await Bun.sleep(5);

        for await (const e of events.ofType(Paid)) {
          got.push(`second:${e.id}`);
          yield undefined;
        }
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [TwoLoops] })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    void bus.publish(new Paid(0));
    void bus.publish(new Paid(1));
    await Bun.sleep(1);
    void bus.publish(new Paid(2));
    // It left its first loop on its own, so idle() doesn't wait for the gap: give it time.
    await Bun.sleep(15);
    await bus.idle();
    expect(got).toEqual(['first:0', 'second:1', 'second:2']);
  });

  test('next() called twice without awaiting gets two events, in order', async () => {
    const got: number[] = [];

    class Eager {
      @Saga()
      s = (events: EventStream): Subscribable<Ship> => ({
        subscribe: () => {
          // The raw stream: two pending next() calls on the queue itself.
          const it = events[Symbol.asyncIterator]();

          void Promise.all([it.next(), it.next()]).then(([a, b]) => {
            got.push((a.value as Paid).id, (b.value as Paid).id);
          });

          return { unsubscribe() {} };
        },
      });
    }
    // It never asks for a third event, so it counts as busy: don't wait for it at shutdown.
    const { logger } = captureLogger();

    @Module({ imports: [CqrsModule.forRoot({ logger, shutdownTimeout: 0 })], providers: [Eager] })
    class M {}
    const app = await start(M);

    void app.get(EventBus).publish(new Paid(1));
    void app.get(EventBus).publish(new Paid(2));
    await Bun.sleep(1);
    expect(got).toEqual([1, 2]);
  });
});
