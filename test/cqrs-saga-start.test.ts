import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Injectable, Module, Scope, inject, type Application } from 'bunavel';
import {
  CommandBus,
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

class Paid {
  constructor(readonly id: number) {}
}
class Kick {}

@CommandHandler(Kick)
class KickHandler {
  static runs = 0;
  execute() {
    KickHandler.runs++;
  }
}
afterEach(() => {
  KickHandler.runs = 0;
});

/** The shape of RxJS `of(new Kick())` or `startWith(new Kick())`: emits inside subscribe(). */
class Eager {
  @Saga()
  s = (): Subscribable<Kick> => ({
    subscribe(observer) {
      observer.next(new Kick());

      return { unsubscribe() {} };
    },
  });
}

describe('saga start', () => {
  test('a saga emitting inside subscribe() reaches a handler listed after it', async () => {
    const { logger, errors } = captureLogger();

    @Module({ imports: [CqrsModule.forRoot({ logger })], providers: [Eager, KickHandler] })
    class M {}
    await start(M);
    await Bun.sleep(1);
    expect(KickHandler.runs).toBe(1);
    expect(errors).toEqual([]);
  });

  test('a saga emitting inside subscribe() reaches a handler listed before it', async () => {
    const { logger, errors } = captureLogger();

    @Module({ imports: [CqrsModule.forRoot({ logger })], providers: [KickHandler, Eager] })
    class M {}
    await start(M);
    await Bun.sleep(1);
    expect(KickHandler.runs).toBe(1);
    expect(errors).toEqual([]);
  });

  test('a saga failing to start keeps failing every later dispatch', async () => {
    class Bad {
      @Saga()
      s = (() => 42) as never;
    }
    let bus: CommandBus | undefined;

    class Grab {
      constructor() {
        bus = inject(CommandBus);
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Grab, Bad, KickHandler] })
    class M {}
    const bootError = await Bunavel.create(M).catch((e: unknown) => e);

    expect((bootError as Error).message).toContain('@Saga Bad.s must return');
    expect(await bus!.execute(new Kick()).catch((e: unknown) => e)).toBe(bootError);
  });

  test('a dispatch while handlers are being registered is refused', async () => {
    const errors: string[] = [];

    @Injectable({ scope: Scope.TRANSIENT })
    @CommandHandler(Kick)
    class Reentrant {
      constructor() {
        // Built again while the explorer registers it.
        inject(CommandBus)
          .execute(new Paid(0))
          .catch((e: unknown) => void errors.push((e as Error).message));
      }
      execute() {}
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [Reentrant] })
    class M {}
    await start(M);
    await Bun.sleep(0);
    expect(errors).toContain(
      'A command, query or event was dispatched while handlers are being registered',
    );
  });
});

describe('what idle() and shutdown wait for', () => {
  test('a saga that left its loop on its own is not waited for', async () => {
    const { logger, errors } = captureLogger();

    class Leaver {
      @Saga()
      async *s(events: EventStream) {
        for await (const e of events.ofType(Paid)) if (e.id === 1) break;

        await new Promise(() => {}); // works on without reading
        yield undefined;
      }
    }
    @Module({
      imports: [CqrsModule.forRoot({ logger, shutdownTimeout: 1000 })],
      providers: [Leaver],
    })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    await bus.publish(new Paid(1));
    await Bun.sleep(1);

    for (let i = 2; i < 5; i++) void bus.publish(new Paid(i)); // held, not awaited

    await bus.idle();
    const t = performance.now();

    await app.close();
    apps.length = 0;
    expect(performance.now() - t).toBeLessThan(100);
    expect(errors).toEqual([]);
  });

  test('a saga that leaves with a long queue keeps sagaQueueWarnAt of it, with one warning', async () => {
    const { logger, warnings } = captureLogger();
    const seen: number[] = [];

    class Burst {
      @Saga()
      async *s(events: EventStream) {
        for await (const e of events.ofType(Paid)) if (e.id === 0) break; // leaves at once

        await Bun.sleep(20); // the queue built while it read stays behind

        for await (const e of events.ofType(Paid)) {
          seen.push(e.id);
          yield undefined;
        }
      }
    }
    @Module({
      imports: [CqrsModule.forRoot({ logger, sagaQueueWarnAt: 5 })],
      providers: [Burst],
    })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    for (let i = 0; i < 50; i++) void bus.publish(new Paid(i)); // queued while it reads

    await Bun.sleep(40);
    await bus.idle();
    expect(seen).toEqual([1, 2, 3, 4, 5]);
    expect(warnings.filter((w) => w.includes("isn't reading"))).toHaveLength(1);
  });

  test('the shutdown timeout log names the saga and says when it is not reading', async () => {
    const { logger, errors } = captureLogger();
    let runs = 0;

    class Flaky {
      @Saga()
      async *s(events: EventStream) {
        if (++runs > 1) await Bun.sleep(1000); // the restart takes long to set up

        for await (const e of events.ofType(Paid)) {
          if (e.id === 1) throw new Error('boom');

          yield undefined;
        }
      }
    }
    @Module({
      imports: [CqrsModule.forRoot({ logger, shutdownTimeout: 20 })],
      providers: [Flaky],
    })
    class M {}
    const app = await start(M);
    const bus = app.get(EventBus);

    await bus.publish(new Paid(1));
    await Bun.sleep(1); // crashed, restarting
    void bus.publish(new Paid(2)); // held for the restarted run
    await app.close();
    apps.length = 0;
    const timeout = errors.find((e) => e.startsWith('shutdown timed out'));

    expect(timeout).toContain(
      "1 saga event(s) not taken (dropped) (@Saga Flaky.s: 1, isn't reading)",
    );
  });
});
