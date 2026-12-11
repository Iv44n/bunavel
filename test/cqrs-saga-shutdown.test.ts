import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, type Application } from 'bunavel';
import {
  CommandHandler,
  CqrsModule,
  EventBus,
  Saga,
  type CqrsLogger,
  type EventStream,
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

describe('saga queues at idle() and shutdown', () => {
  test('idle() waits until every saga has taken its queued events', async () => {
    @Module({ imports: [CqrsModule.forRoot()], providers: [slowSaga(3), ShipHandler] })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    for (let i = 1; i <= 4; i++) void bus.publish(new Paid(i));

    await bus.idle();
    expect(ShipHandler.shipped).toEqual([1, 2, 3, 4]);
  });

  test('shutdown lets sagas take their queued events', async () => {
    @Module({ imports: [CqrsModule.forRoot()], providers: [slowSaga(2), ShipHandler] })
    class M {}
    const app = await start(M);

    for (let i = 1; i <= 5; i++) void app.get(EventBus).publish(new Paid(i));

    await app.close();
    apps.length = 0;
    expect(ShipHandler.shipped).toEqual([1, 2, 3, 4, 5]);
  });

  test('shutdown gives up after shutdownTimeout and logs how many saga events it dropped', async () => {
    const { logger, errors } = captureLogger();

    @Module({
      imports: [CqrsModule.forRoot({ logger, shutdownTimeout: 20 })],
      providers: [slowSaga(1000), ShipHandler],
    })
    class M {}
    const app = await start(M);

    for (let i = 1; i <= 4; i++) void app.get(EventBus).publish(new Paid(i));

    await app.close();
    apps.length = 0;
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('shutdown timed out after 20ms');
    expect(errors[0]).toContain('4 saga event(s) not taken (dropped)'); // 3 queued + 1 in flight
  });

  test('async setup with close(): held events are taken before shutdown completes', async () => {
    const got: number[] = [];

    class Slow {
      @Saga()
      async *s(events: EventStream) {
        await Bun.sleep(5);

        for await (const e of events.ofType(Paid)) {
          got.push(e.id);
          yield undefined;
        }
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Slow] })
    class M {}
    const app = await start(M);

    for (let i = 0; i < 3; i++) void app.get(EventBus).publish(new Paid(i));

    await app.get(EventBus).idle(); // held events count: idle() waits for the setup and them
    expect(got).toEqual([0, 1, 2]);
    void app.get(EventBus).publish(new Paid(3));
    await app.close(); // it reads: shutdown waits for the new one too
    apps.length = 0;
    expect(got).toEqual([0, 1, 2, 3]);
  });

  test('shutdown does not wait for a saga that has not read yet', async () => {
    const got: number[] = [];
    const { logger, errors } = captureLogger();

    class NotYet {
      @Saga()
      async *s(events: EventStream) {
        await Bun.sleep(50);

        for await (const e of events.ofType(Paid)) {
          got.push(e.id);
          yield undefined;
        }
      }
    }
    @Module({ imports: [CqrsModule.forRoot({ logger })], providers: [NotYet] })
    class M {}
    const app = await start(M);

    void app.get(EventBus).publish(new Paid(0));
    const t = performance.now();

    await app.close();
    apps.length = 0;
    expect(performance.now() - t).toBeLessThan(40);
    expect(errors).toEqual([]);
    await Bun.sleep(60);
    expect(got).toEqual([]); // stopped before it read
  });

  test('a saga that left its loop and reads again counts toward idle() again', async () => {
    const got: string[] = [];

    class Again {
      @Saga()
      async *s(events: EventStream) {
        for await (const e of events.ofType(Paid)) {
          got.push(`first:${e.id}`);
          break;
        }

        await Bun.sleep(5);

        for await (const e of events.ofType(Paid)) {
          await Bun.sleep(10); // slow: idle() must wait for it
          got.push(`second:${e.id}`);
          yield undefined;
        }
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Again] })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    for (let i = 0; i < 3; i++) void bus.publish(new Paid(i));

    await Bun.sleep(10); // reading again by now
    await bus.idle();
    expect(got).toEqual(['first:0', 'second:1', 'second:2']);
    void bus.publish(new Paid(3));
    await app.close(); // and shutdown waits for it again
    apps.length = 0;
    expect(got.at(-1)).toBe('second:3');
  });

  test('a queue longer than sagaQueueWarnAt is kept whole across a re-read and a restart', async () => {
    const { logger, warnings } = captureLogger();
    const got: number[] = [];
    let runs = 0;

    class Long {
      @Saga()
      async *s(events: EventStream) {
        const run = ++runs;

        for await (const e of events.ofType(Paid)) {
          await Bun.sleep(1); // slow: the queue builds while it reads

          if (run === 1 && e.id === 0) break; // leaves...

          if (run === 1 && e.id === 1) throw new Error('crash'); // ...and later crashes

          got.push(e.id);
          yield undefined;
        }

        // ...and reads again at once, in the same turn.
        for await (const e of events.ofType(Paid)) {
          if (run === 1 && e.id === 1) throw new Error('crash');

          got.push(e.id);
          yield undefined;
        }
      }
    }
    @Module({
      imports: [CqrsModule.forRoot({ logger, sagaQueueWarnAt: 3 })],
      providers: [Long],
    })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    for (let i = 0; i < 10; i++) void bus.publish(new Paid(i));

    await Bun.sleep(5);
    await bus.idle();
    expect(runs).toBe(2);
    expect(got).toEqual([2, 3, 4, 5, 6, 7, 8, 9]); // nothing trimmed (1 was in flight)
    expect(warnings.filter((w) => w.includes("isn't reading"))).toEqual([]);
  });
});
