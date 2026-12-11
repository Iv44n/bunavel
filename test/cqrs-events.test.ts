import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, inject, type Application } from 'bunavel';
import {
  CommandBus,
  CommandHandler,
  CqrsModule,
  EventBus,
  EventsHandler,
  UnhandledExceptionBus,
  type CqrsLogger,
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

describe('EventBus', () => {
  class OrderPlaced {
    constructor(readonly id: number) {}
  }
  class OrderCancelled {
    constructor(readonly id: number) {}
  }

  test('one event reaches every handler, in registration order, synchronously started', async () => {
    const log: string[] = [];

    @EventsHandler(OrderPlaced)
    class Mail {
      handle(e: OrderPlaced) {
        log.push(`mail:${e.id}`);
      }
    }
    @EventsHandler(OrderPlaced, OrderCancelled)
    class Audit {
      async handle(e: OrderPlaced | OrderCancelled) {
        log.push(`audit-start:${e.constructor.name}`);
        await Bun.sleep(5);
        log.push(`audit-end:${e.constructor.name}`);
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Mail, Audit] })
    class M {}

    const app = await start(M);
    const bus = app.get(EventBus);
    const done = bus.publish(new OrderPlaced(1));

    expect(log).toEqual(['mail:1', 'audit-start:OrderPlaced']); // started before publish returns
    await done; // resolves once every handler settled
    expect(log).toEqual(['mail:1', 'audit-start:OrderPlaced', 'audit-end:OrderPlaced']);
    await bus.publish(new OrderCancelled(2));
    expect(log.slice(3)).toEqual(['audit-start:OrderCancelled', 'audit-end:OrderCancelled']);
  });

  test('an event with no handler is fine', async () => {
    class Nobody {}
    @Module({ imports: [CqrsModule.forRoot()] })
    class M {}
    const app = await start(M);

    expect(await app.get(EventBus).publish(new Nobody())).toBeUndefined();
  });

  test('publish() refuses an array and points to publishAll()', async () => {
    @Module({ imports: [CqrsModule.forRoot()] })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    expect(() => bus.publish([new OrderPlaced(1)])).toThrow('use publishAll() for an array');
    expect(() => bus.publishAll([[new OrderPlaced(1)]] as never)).toThrow('takes a flat array');
  });

  test('subscribe() returns a function that also has .unsubscribe()', async () => {
    @EventsHandler(OrderPlaced)
    class Fail {
      handle() {
        throw new Error('x');
      }
    }
    const { logger } = captureLogger();

    @Module({ imports: [CqrsModule.forRoot({ logger })], providers: [Fail] })
    class M {}
    const app = await start(M);
    let n = 0;
    const sub = app.get(UnhandledExceptionBus).subscribe(() => void n++);

    await app.get(EventBus).publish(new OrderPlaced(1));
    sub.unsubscribe();
    await app.get(EventBus).publish(new OrderPlaced(2));
    expect(n).toBe(1);
    sub(); // idempotent
    sub.unsubscribe();
  });

  test('publishAll() publishes in order and validates every event first', async () => {
    const seen: number[] = [];

    @EventsHandler(OrderPlaced)
    class H {
      handle(e: OrderPlaced) {
        seen.push(e.id);
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [H] })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    await bus.publishAll([new OrderPlaced(1), new OrderPlaced(2), new OrderPlaced(3)]);
    expect(seen).toEqual([1, 2, 3]);
    expect(() => bus.publishAll([new OrderPlaced(4), { nope: 1 }])).toThrow(TypeError);
    expect(seen).toEqual([1, 2, 3]); // nothing published from a bad batch
    expect(() => bus.publishAll('x' as unknown as object[])).toThrow('takes an array');
  });

  test('handler errors go to the UnhandledExceptionBus; the publisher and other handlers are unaffected', async () => {
    const ran: string[] = [];

    @EventsHandler(OrderPlaced)
    class SyncFail {
      handle() {
        throw new Error('sync');
      }
    }
    @EventsHandler(OrderPlaced)
    class AsyncFail {
      async handle() {
        await Bun.sleep(1);
        throw new Error('async');
      }
    }
    @EventsHandler(OrderPlaced)
    class Ok {
      handle() {
        ran.push('ok');
      }
    }
    const { logger, errors } = captureLogger();

    @Module({ imports: [CqrsModule.forRoot({ logger })], providers: [SyncFail, AsyncFail, Ok] })
    class M {}

    const app = await start(M);
    const infos: UnhandledExceptionInfo[] = [];
    const off = app.get(UnhandledExceptionBus).subscribe((info) => void infos.push(info));
    const event = new OrderPlaced(7);

    await app.get(EventBus).publish(event); // resolves, never rejects
    expect(ran).toEqual(['ok']);
    expect(infos.map((i) => [i.handler, i.source, (i.exception as Error).message])).toEqual([
      ['SyncFail.handle', 'event-handler', 'sync'],
      ['AsyncFail.handle', 'event-handler', 'async'],
    ]);
    expect(infos[0]!.cause).toBe(event);
    expect(errors).toEqual([]); // a subscriber took them: nothing logged
    off();
    infos.length = 0;
    await app.get(EventBus).publish(event);
    expect(infos).toEqual([]);
    expect(errors).toHaveLength(2); // unsubscribed: logged instead
  });

  test('with no subscriber, unhandled exceptions are logged; a throwing subscriber is logged too', async () => {
    @EventsHandler(OrderPlaced)
    class Fail {
      handle() {
        throw new Error('nobody listens');
      }
    }
    const { logger, errors } = captureLogger();

    @Module({ imports: [CqrsModule.forRoot({ logger })], providers: [Fail] })
    class M {}
    const app = await start(M);

    await app.get(EventBus).publish(new OrderPlaced(1));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toBe('unhandled exception in Fail.handle (event-handler)');
    expect((errors[0]!.error as Error).message).toBe('nobody listens');

    const bus = app.get(UnhandledExceptionBus);

    bus.subscribe(() => {
      throw new Error('bad subscriber');
    });
    bus.subscribe(async () => {
      throw new Error('bad async subscriber');
    });
    let reached = false;

    bus.subscribe(() => void (reached = true));
    await app.get(EventBus).publish(new OrderPlaced(2));
    await Bun.sleep(0);
    expect(reached).toBe(true);
    expect(errors.slice(1).map((e) => (e.error as Error).message)).toEqual([
      'bad subscriber',
      'bad async subscriber',
    ]);
    expect(() => bus.subscribe('x' as never)).toThrow('takes a function');
  });

  test('a throwing logger never breaks publishing', async () => {
    @EventsHandler(OrderPlaced)
    class Fail {
      handle() {
        throw new Error('x');
      }
    }
    const logger: CqrsLogger = {
      error: () => {
        throw new Error('logger down');
      },
    };

    @Module({ imports: [CqrsModule.forRoot({ logger })], providers: [Fail] })
    class M {}
    const app = await start(M);

    expect(await app.get(EventBus).publish(new OrderPlaced(1))).toBeUndefined();
  });

  test('handlers match the exact class: a subclass event has its own handlers', async () => {
    class Special extends OrderPlaced {}
    const seen: string[] = [];

    @EventsHandler(OrderPlaced)
    class Base {
      handle() {
        seen.push('base');
      }
    }
    @EventsHandler(Special)
    class Sub {
      handle() {
        seen.push('special');
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Base, Sub] })
    class M {}
    const app = await start(M);

    await app.get(EventBus).publish(new Special(1));
    expect(seen).toEqual(['special']);
  });

  test('a class can be a command handler and an event handler at once', async () => {
    class Do {}
    class Done {}
    @CommandHandler(Do)
    @EventsHandler(Done)
    class Both {
      log: string[] = [];
      private readonly events = inject(EventBus);
      async execute() {
        this.log.push('execute');
        await this.events.publish(new Done());
      }
      handle() {
        this.log.push('handle');
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Both] })
    class M {}
    const app = await start(M);

    await app.get(CommandBus).execute(new Do());
    expect(app.get(Both).log).toEqual(['execute', 'handle']);
  });

  test('idle() and shutdown wait for running handlers', async () => {
    let finished = 0;

    @EventsHandler(OrderPlaced)
    class Slow {
      async handle() {
        await Bun.sleep(20);
        finished++;
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Slow] })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    void bus.publish(new OrderPlaced(1));
    await bus.idle();
    expect(finished).toBe(1);
    void bus.publish(new OrderPlaced(2));
    await app.close();
    apps.length = 0;
    expect(finished).toBe(2);
  });

  test('shutdown gives up after shutdownTimeout and logs', async () => {
    @EventsHandler(OrderPlaced)
    class Stuck {
      handle() {
        return new Promise(() => {});
      }
    }
    const { logger, errors } = captureLogger();

    @Module({
      imports: [CqrsModule.forRoot({ logger, shutdownTimeout: 10 })],
      providers: [Stuck],
    })
    class M {}
    const app = await start(M);

    void app.get(EventBus).publish(new OrderPlaced(1));
    await app.close();
    apps.length = 0;
    expect(errors[0]!.message).toContain('shutdown timed out after 10ms with 1');
  });
});
