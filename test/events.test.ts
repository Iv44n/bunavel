import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Get,
  Injectable,
  InjectionToken,
  Module,
  REQUEST,
  Scope,
  UseGuards,
  inject,
  type Application,
} from 'bunavel';
import { EventEmitter, EventsModule, OnEvent, type EventsLogger } from 'bunavel/events';

type Order = { id: number; total: number };

declare module 'bunavel' {
  interface Register {
    events: {
      'order.created': Order;
      'order.paid': { id: number; at: Date };
      'app.ready': undefined;
    };
  }
}

function captureLogger() {
  const errors: Array<{ message: string; error: unknown }> = [];
  const logger: EventsLogger = { error: (message, error) => errors.push({ message, error }) };

  return { logger, errors };
}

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

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('@OnEvent', () => {
  test('decorated methods receive the payload and the event name', async () => {
    class Mailer {
      got: Array<[Order, string | symbol]> = [];
      @OnEvent('order.created')
      onCreated(order: Order, event: string | symbol) {
        this.got.push([order, event]);
      }
    }
    @Module({ imports: [EventsModule.forRoot()], providers: [Mailer] })
    class M {}

    const app = await start(M);
    const events = app.get(EventEmitter);

    expect(events.emit('order.created', { id: 1, total: 5 })).toBe(true);
    expect(app.get(Mailer).got).toEqual([[{ id: 1, total: 5 }, 'order.created']]);
    expect(events.emit('order.paid', { id: 1, at: new Date() })).toBe(false);
  });

  test('several names, stacked decorators, controllers and imported modules', async () => {
    const seen: string[] = [];

    class Audit {
      @OnEvent(['order.created', 'order.paid'])
      @OnEvent('user.deleted')
      any(_payload: unknown, event: string | symbol) {
        seen.push(`audit:${String(event)}`);
      }
    }
    @Module({ providers: [Audit] })
    class Feature {}

    @Controller('/c')
    class C {
      @Get('/')
      get() {}
      @OnEvent('user.deleted')
      onDeleted() {
        seen.push('controller');
      }
    }
    @Module({ imports: [Feature, EventsModule.forRoot()], controllers: [C] })
    class M {}

    const events = (await start(M)).get(EventEmitter);

    events.emit('order.created', { id: 1, total: 1 });
    events.emit('order.paid', { id: 1, at: new Date() });
    events.emit('user.deleted', { id: 'u1' });
    expect(seen).toEqual([
      'audit:order.created',
      'audit:order.paid',
      'audit:user.deleted',
      'controller',
    ]);
  });

  test('rejects empty names', () => {
    expect(() => OnEvent('')).toThrow(/non-empty string/);
    expect(() => OnEvent([])).toThrow(/at least one/);
  });
});

describe('emit and emitAsync', () => {
  test('emitAsync waits for every listener and returns results in order', async () => {
    const events = new EventEmitter();

    events.on('job', async () => {
      await Bun.sleep(5);

      return 'slow';
    });
    events.on('job', () => 'sync');
    events.on('job', () => 'deferred', { async: true });
    expect(await events.emitAsync('job')).toEqual(['slow', 'sync', 'deferred']);
    expect(await events.emitAsync('nobody')).toEqual([]);
  });

  test('async listeners run after emit() returns', async () => {
    const events = new EventEmitter();
    const order: string[] = [];

    events.on('x', () => void order.push('async'), { async: true });
    events.on('x', () => void order.push('sync'));
    events.emit('x');
    order.push('after emit');
    expect(order).toEqual(['sync', 'after emit']);
    await events.idle();
    expect(order).toEqual(['sync', 'after emit', 'async']);
  });

  test('prependListener puts a listener first', () => {
    const events = new EventEmitter();
    const order: number[] = [];

    events.on('x', () => void order.push(1));
    events.on('x', () => void order.push(2));
    events.on('x', () => void order.push(0), { prependListener: true });
    events.on('x.*', () => void order.push(-1), { prependListener: true });
    events.emit('x');
    expect(order).toEqual([0, 1, 2]);
    order.length = 0;
    events.on('*', () => void order.push(3));
    events.emit('x');
    expect(order).toEqual([0, 1, 2, 3]);
  });

  test('on/off/once, unsubscribe and removeAllListeners', () => {
    const events = new EventEmitter();
    const calls: string[] = [];
    const a = () => void calls.push('a');

    events.on('x', a);
    const off = events.on(['x', 'y'], () => void calls.push('b'));

    events.once(['x', 'y'], () => void calls.push('once'));
    expect(events.listenerCount('x')).toBe(3);

    events.emit('y');
    events.emit('x');
    expect(calls).toEqual(['b', 'once', 'a', 'b']);

    expect(events.off('x', a)).toBe(true);
    expect(events.off('x', a)).toBe(false);
    off();
    off();
    calls.length = 0;
    events.emit('x');
    events.emit('y');
    expect(calls).toEqual([]);
    expect(events.eventNames()).toEqual([]);

    events.on('x', a);
    events.on('x.*', a);
    events.removeAllListeners('x');
    expect(events.eventNames()).toEqual(['x.*']);
    events.removeAllListeners();
    expect(events.listenerCount('x.y')).toBe(0);
  });

  test('a once listener fires once even when emitted from inside itself', () => {
    const events = new EventEmitter();
    let n = 0;

    events.once('x', () => {
      n++;
      events.emit('x');
    });
    events.emit('x');
    expect(n).toBe(1);
  });

  test('listeners added or removed during an emit apply from the next one', () => {
    const events = new EventEmitter();
    const calls: string[] = [];

    events.on('x', () => {
      calls.push('first');
      events.on('x', () => void calls.push('added'));
    });
    events.emit('x');
    expect(calls).toEqual(['first']);
    events.emit('x');
    expect(calls).toEqual(['first', 'first', 'added']);
  });

  test('symbols are exact names', () => {
    const events = new EventEmitter();
    const sym = Symbol('tick');
    let got: unknown;

    events.on(sym, (p) => (got = p));
    expect(events.emit(sym, 42)).toBe(true);
    expect(got).toBe(42);
  });

  test('validates names and listeners', () => {
    const events = new EventEmitter();

    expect(() => events.on('', () => {})).toThrow(/non-empty string/);
    expect(() => events.on([], () => {})).toThrow(/at least one/);
    // @ts-expect-error not a function
    expect(() => events.on('x', 1)).toThrow(/must be a function/);
    expect(() => new EventEmitter({ delimiter: '' })).toThrow(/delimiter/);
  });
});

describe('wildcards', () => {
  function record(events: EventEmitter, pattern: string, into: string[]) {
    events.on(pattern, (_p, e) => void into.push(`${pattern} ← ${String(e)}`));
  }

  test('* is one segment, ** any number (including none)', () => {
    const events = new EventEmitter();
    const got: string[] = [];

    record(events, 'shop.*', got);
    record(events, 'shop.**', got);
    record(events, '*.created', got);
    record(events, 'a.**.z', got);
    record(events, '**', got);

    events.emit('shop.created');
    expect(got).toEqual([
      'shop.* ← shop.created',
      'shop.** ← shop.created',
      '*.created ← shop.created',
      '** ← shop.created',
    ]);
    got.length = 0;
    events.emit('shop.item.added');
    expect(got).toEqual(['shop.** ← shop.item.added', '** ← shop.item.added']);
    got.length = 0;
    events.emit('shop');
    expect(got).toEqual(['shop.** ← shop', '** ← shop']);
    got.length = 0;
    events.emit('a.z');
    events.emit('a.b.c.z');
    events.emit('a.b.c');
    expect(got).toEqual([
      'a.**.z ← a.z',
      '** ← a.z',
      'a.**.z ← a.b.c.z',
      '** ← a.b.c.z',
      '** ← a.b.c',
    ]);
  });

  test('exact and wildcard listeners run in registration shop', () => {
    const events = new EventEmitter();
    const got: string[] = [];

    events.on('shop.*', () => void got.push('wild 1'));
    events.on('shop.created', () => void got.push('exact'));
    events.on('shop.*', () => void got.push('wild 2'));
    events.emit('shop.created');
    expect(got).toEqual(['wild 1', 'exact', 'wild 2']);
  });

  test('a pattern added after an emit is seen by the next emit (cache invalidation)', () => {
    const events = new EventEmitter();
    const got: string[] = [];

    events.on('a.*', () => void got.push('a.*'));
    events.emit('a.b');
    const off = events.on('*.b', () => void got.push('*.b'));

    events.emit('a.b');
    off();
    events.emit('a.b');
    expect(got).toEqual(['a.*', 'a.*', '*.b', 'a.*']);
    expect(events.listenerCount('a.b')).toBe(1);
  });

  test('a segment is a wildcard only when it is exactly * or **', () => {
    const events = new EventEmitter();
    const got: string[] = [];

    record(events, 'shop*', got);
    events.emit('shops');
    expect(got).toEqual([]);
    events.emit('shop*');
    expect(got).toEqual(['shop* ← shop*']);
  });

  test('wildcard: false treats * literally; delimiter is configurable', () => {
    const literal = new EventEmitter({ wildcard: false });
    const got: string[] = [];

    record(literal, 'shop.*', got);
    literal.emit('shop.created');
    literal.emit('shop.*');
    expect(got).toEqual(['shop.* ← shop.*']);

    const colon = new EventEmitter({ delimiter: ':' });
    const got2: string[] = [];

    record(colon, 'shop:*', got2);
    colon.emit('shop:created');
    colon.emit('shop.created');
    expect(got2).toEqual(['shop:* ← shop:created']);
  });

  test('forRoot options reach the emitter', async () => {
    @Module({ imports: [EventsModule.forRoot({ wildcard: false, delimiter: '/' })] })
    class M {}
    const events = (await start(M)).get(EventEmitter);

    expect(events.wildcard).toBe(false);
    expect(events.delimiter).toBe('/');
  });
});

describe('errors', () => {
  test('a failing listener is logged with event and Class.method; others still run', async () => {
    const { logger, errors } = captureLogger();
    const ran: string[] = [];

    class Listeners {
      @OnEvent('order.created')
      throws() {
        throw new Error('sync boom');
      }
      @OnEvent('order.created')
      async rejects() {
        throw new Error('async boom');
      }
      @OnEvent('order.created')
      fine() {
        ran.push('fine');
      }
    }
    @Module({ imports: [EventsModule.forRoot({ logger })], providers: [Listeners] })
    class M {}

    const events = (await start(M)).get(EventEmitter);

    expect(() => events.emit('order.created', { id: 1, total: 1 })).not.toThrow();
    expect(ran).toEqual(['fine']);
    await events.idle();
    expect(errors.map((e) => e.message)).toEqual([
      'listener Listeners.throws for "order.created" failed',
      'listener Listeners.rejects for "order.created" failed',
    ]);
    expect((errors[1]!.error as Error).message).toBe('async boom');

    errors.length = 0;
    // Suppressed by default: emitAsync resolves, with undefined for the failed ones.
    expect(await events.emitAsync('order.created', { id: 2, total: 1 })).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(errors).toHaveLength(2);
  });

  test('suppressErrors: false makes emitAsync reject after every listener settles', async () => {
    const { logger, errors } = captureLogger();
    const events = new EventEmitter({ logger });
    let slowDone = false;

    events.on(
      'x',
      () => {
        throw new Error('first');
      },
      { suppressErrors: false, name: 'strict' },
    );
    events.on(
      'x',
      async () => {
        await Bun.sleep(10);
        slowDone = true;
      },
      { name: 'slow' },
    );
    events.on('x', () => Promise.reject(new Error('second')), {
      suppressErrors: false,
      name: 'strict2',
    });
    await expect(events.emitAsync('x')).rejects.toThrow('first');
    expect(slowDone).toBe(true);
    // The first error is the rejection; the others are logged.
    expect(errors.map((e) => e.message)).toEqual(['listener strict2 for "x" failed']);

    // emit() never throws, even for suppressErrors: false: it logs.
    errors.length = 0;
    expect(events.emit('x')).toBe(true);
    await events.idle();
    expect(errors.map((e) => e.message)).toEqual([
      'listener strict for "x" failed',
      'listener strict2 for "x" failed',
    ]);
  });

  test('an async listener that throws is logged, not an unhandled rejection', async () => {
    const { logger, errors } = captureLogger();
    const events = new EventEmitter({ logger });

    events.on(
      'x',
      function boom() {
        throw new Error('later');
      },
      { async: true },
    );
    events.emit('x');
    await events.idle();
    expect(errors.map((e) => e.message)).toEqual(['listener boom for "x" failed']);
  });

  test('a throwing logger does not break the emitter', () => {
    const events = new EventEmitter({
      logger: {
        error() {
          throw new Error('logger down');
        },
      },
    });
    let ran = false;

    events.on('x', () => {
      throw new Error('boom');
    });
    events.on('x', () => void (ran = true));
    expect(() => events.emit('x')).not.toThrow();
    expect(ran).toBe(true);
  });
});

describe('ordering', () => {
  test('listeners are registered before any onApplicationBootstrap hook', async () => {
    const got: string[] = [];
    let countAtBootstrap = -1;

    // Constructed first (its module is imported before the listener's).
    @Injectable()
    class Starter {
      private readonly events = inject(EventEmitter);
      onApplicationBootstrap() {
        countAtBootstrap = this.events.listenerCount('app.ready');
        this.events.emit('app.ready');
      }
    }
    @Module({ providers: [Starter] })
    class StarterModule {}

    class Ready {
      @OnEvent('app.ready')
      ready() {
        got.push('ready');
      }
    }
    @Module({ providers: [Ready] })
    class ReadyModule {}

    @Module({ imports: [StarterModule, EventsModule.forRoot(), ReadyModule] })
    class M {}

    await start(M);
    expect(countAtBootstrap).toBe(1);
    expect(got).toEqual(['ready']);
  });

  test('emitting from onModuleInit reaches every singleton listener', async () => {
    const got: string[] = [];

    // Its onModuleInit runs before EventsExplorer's (it is built first).
    @Injectable()
    class Early {
      private readonly events = inject(EventEmitter);
      onModuleInit() {
        this.events.emit('order.created', { id: 7, total: 1 });
      }
    }
    @Module({ providers: [Early] })
    class EarlyModule {}

    class Late {
      @OnEvent('order.*')
      on(order: Order) {
        got.push(`late:${order.id}`);
      }
    }
    @Module({ providers: [Late] })
    class LateModule {}

    @Module({ imports: [EarlyModule, EventsModule.forRoot(), LateModule] })
    class M {}

    const app = await Bunavel.create(M);

    apps.push(app);
    expect(got).toEqual(['late:7']);
    await app.init();
    // Registered once, not again at init().
    app.get(EventEmitter).emit('order.created', { id: 8, total: 1 });
    expect(got).toEqual(['late:7', 'late:8']);
  });
});

describe('scopes', () => {
  test('a request-scoped listener fails boot', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class PerRequest {
      @OnEvent('order.created')
      on() {}
    }
    @Module({ imports: [EventsModule.forRoot()], providers: [PerRequest] })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow(
      '@OnEvent on PerRequest.on, but PerRequest is request-scoped. Event listeners need a singleton',
    );
  });

  test('a bubbled request-scoped listener names the chain', async () => {
    class Bubbled {
      readonly req = inject(REQUEST);
      @OnEvent('order.created')
      on() {}
    }
    @Module({ imports: [EventsModule.forRoot()], providers: [Bubbled] })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow(
      /@OnEvent on Bubbled\.on, but Bubbled is request-scoped \(it injects .*REQUEST.*\)/,
    );
  });

  test('a transient listener fails boot', async () => {
    @Injectable({ scope: Scope.TRANSIENT })
    class Fresh {
      @OnEvent('order.created')
      on() {}
    }
    @Module({ imports: [EventsModule.forRoot()], providers: [Fresh] })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow('@OnEvent on Fresh.on, but Fresh is transient');
  });
});

describe('lifecycle', () => {
  test('shutdown waits for running listeners, then removes every listener', async () => {
    let finished = false;

    class Slow {
      @OnEvent('job', { async: true })
      async run() {
        await Bun.sleep(20);
        finished = true;
      }
    }
    @Module({ imports: [EventsModule.forRoot()], providers: [Slow] })
    class M {}

    const app = await start(M);
    const events = app.get(EventEmitter);

    events.on('manual', () => {});
    events.emit('job');
    await apps.pop()!.close();
    expect(finished).toBe(true);
    expect(events.eventNames()).toEqual([]);
    expect(events.emit('job')).toBe(false);
  });

  test('shutdownTimeout bounds the wait', async () => {
    const { logger, errors } = captureLogger();

    class Stuck {
      @OnEvent('job')
      run() {
        return new Promise(() => {});
      }
    }
    @Module({
      imports: [EventsModule.forRoot({ logger, shutdownTimeout: 10 })],
      providers: [Stuck],
    })
    class M {}
    const app = await start(M);

    app.get(EventEmitter).emit('job');
    await apps.pop()!.close();
    expect(errors[0]!.message).toMatch(/shutdown timed out after 10ms with 1 listener/);
  });

  test('apps are isolated: each emitter calls only its own instances', async () => {
    class Counter {
      hits = 0;
      @OnEvent('order.created')
      on() {
        this.hits++;
      }
    }
    @Module({ imports: [EventsModule.forRoot()], providers: [Counter] })
    class M {}

    const a = await start(M);
    const b = await start(M);
    const ea = a.get(EventEmitter);
    const eb = b.get(EventEmitter);

    expect(ea).not.toBe(eb);
    ea.emit('order.created', { id: 1, total: 1 });
    ea.emit('order.created', { id: 2, total: 1 });
    eb.emit('order.created', { id: 3, total: 1 });
    expect(a.get(Counter).hits).toBe(2);
    expect(b.get(Counter).hits).toBe(1);
    expect(ea.listenerCount('order.created')).toBe(1);

    await a.close();
    expect(ea.listenerCount('order.created')).toBe(0);
    eb.emit('order.created', { id: 4, total: 1 });
    expect(b.get(Counter).hits).toBe(2);
  });
});

describe('typing', () => {
  test('registered names check payloads; other names are unknown', async () => {
    const events = new EventEmitter();

    events.emit('order.created', { id: 1, total: 2 });
    events.emit('app.ready');
    events.emit('anything.else', 123);
    events.emit('anything.else');
    // @ts-expect-error wrong payload for a registered event
    events.emit('order.created', { id: 'x' });
    // @ts-expect-error the payload is required
    events.emit('order.created');
    // @ts-expect-error wrong payload for a registered event
    void events.emitAsync('order.paid', { id: 1 });

    events.on('order.created', (order) => {
      const total: number = order.total;

      return total;
    });
    // @ts-expect-error listener expects the wrong payload
    events.on('order.created', (order: { name: string }) => order);
    // Several names: the payload is the union.
    events.on(['order.created', 'order.paid'], (p: Order | { id: number; at: Date }) => p.id);
    // @ts-expect-error a listener for both must accept both
    events.on(['order.created', 'order.paid'], (p: Order) => p);
    // Unknown names and wildcard patterns: the listener chooses its type.
    events.on('user.deleted', (user: { id: string }) => user.id);
    events.on('order.*', (p: unknown) => p);
    await tick();
  });

  test('@OnEvent checks the method parameter for registered names', () => {
    class Ok {
      @OnEvent('order.created')
      a(order: Order) {
        return order.total;
      }
      @OnEvent('order.created')
      b() {}
      @OnEvent(['order.created', 'order.paid'])
      c(p: { id: number }) {
        return p.id;
      }
      @OnEvent('user.deleted')
      d(user: { id: string }) {
        return user.id;
      }
      @OnEvent('order.**')
      e(payload: unknown, event: string | symbol) {
        return [payload, event];
      }
    }
    class Bad {
      // @ts-expect-error parameter does not match the registered payload
      @OnEvent('order.created')
      a(order: { name: string }) {
        return order;
      }
      // @ts-expect-error a listener for both must accept both payloads
      @OnEvent(['order.created', 'order.paid'])
      b(p: Order) {
        return p;
      }
    }
    expect([Ok, Bad]).toHaveLength(2);
  });
});

describe('discovery edge cases', () => {
  test('a guard used only via @UseGuards is discovered, also by bootstrap emits', async () => {
    const got: string[] = [];

    // Built before the guard (which only init() builds); its onApplicationBootstrap
    // runs before EventsExplorer's.
    @Injectable()
    class Starter {
      private readonly events = inject(EventEmitter);
      onApplicationBootstrap() {
        this.events.emit('app.ready');
      }
    }
    class G {
      canActivate() {
        return true;
      }
      @OnEvent('app.ready')
      ready() {
        got.push('guard');
      }
    }
    @Controller('/c')
    class C {
      @Get('/')
      @UseGuards(G)
      get() {
        return 'ok';
      }
    }
    @Module({ providers: [Starter] })
    class StarterModule {}
    @Module({ imports: [StarterModule, EventsModule.forRoot()], controllers: [C] })
    class M {}

    const app = await start(M);

    expect(got).toEqual(['guard']);
    app.get(EventEmitter).emit('app.ready');
    expect(got).toEqual(['guard', 'guard']);
  });

  test('a request-scoped guard with @OnEvent fails init()', async () => {
    class G {
      readonly req = inject(REQUEST);
      canActivate() {
        return true;
      }
      @OnEvent('app.ready')
      ready() {}
    }
    @Controller('/c')
    class C {
      @Get('/')
      @UseGuards(G)
      get() {}
    }
    @Module({ imports: [EventsModule.forRoot()], controllers: [C] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    await expect(app.init()).rejects.toThrow(/@OnEvent on G\.ready, but G is request-scoped/);
  });

  test('an override decorated again replaces the inherited listener', async () => {
    const got: string[] = [];

    class Base {
      @OnEvent('x')
      h() {
        got.push('base');
      }
    }
    class Child extends Base {
      @OnEvent('x')
      @OnEvent('y')
      override h() {
        got.push('child');
      }
    }
    class Other extends Base {
      @OnEvent('z')
      other() {
        got.push('other');
      }
    }
    @Module({ imports: [EventsModule.forRoot()], providers: [Child, Other] })
    class M {}
    const events = (await start(M)).get(EventEmitter);

    events.emit('x');
    expect(got).toEqual(['child', 'base']);
    got.length = 0;
    events.emit('y');
    events.emit('z');
    expect(got).toEqual(['child', 'other']);
  });

  test('@OnEvent on a static or private method throws', () => {
    expect(() => {
      class S {
        @OnEvent('x')
        static s() {}
      }

      return S;
    }).toThrow("@OnEvent can't be used on static method s");
    expect(() => {
      class P {
        @OnEvent('x')
        #p() {}
        q() {
          this.#p();
        }
      }

      return P;
    }).toThrow("@OnEvent can't be used on private method #p");
  });

  test('a useValue without a constructor does not break discovery', async () => {
    @Module({
      imports: [EventsModule.forRoot()],
      providers: [{ provide: new InjectionToken<object>('V'), useValue: Object.create(null) }],
    })
    class M {}
    await start(M);
  });
});

describe('emitter edge cases', () => {
  test('a listener that awaits app.close() logs a hint when the drain times out', async () => {
    const { logger, errors } = captureLogger();
    let app!: Application;
    let closed = false;

    class Stopper {
      @OnEvent('stop')
      async stop() {
        await app.close();
        closed = true;
      }
    }
    @Module({
      imports: [EventsModule.forRoot({ logger, shutdownTimeout: 20 })],
      providers: [Stopper],
    })
    class M {}
    app = await Bunavel.create(M);
    await app.init();
    const events = app.get(EventEmitter);

    events.emit('stop');
    await events.idle();
    expect(closed).toBe(true);
    expect(errors[0]!.message).toMatch(/awaits app\.close\(\) waits for itself/);
  });

  test('a once listener removed during an emit still runs in it, like on()', () => {
    const events = new EventEmitter();
    const got: string[] = [];

    let offOn: () => void = () => {};

    let offOnce: () => void = () => {};

    events.on('x', () => {
      offOn();
      offOnce();
      got.push('a');
    });
    offOn = events.on('x', () => void got.push('on'));
    offOnce = events.once('x', () => void got.push('once'));
    events.emit('x');
    expect(got).toEqual(['a', 'on', 'once']);
    got.length = 0;
    events.emit('x');
    expect(got).toEqual(['a']);
  });

  test('emit() returns whether a listener actually ran', () => {
    const events = new EventEmitter();
    const results: boolean[] = [];

    events.once('x', () => void results.push(events.emit('x')));
    expect(events.emit('x')).toBe(true);
    expect(results).toEqual([false]);
  });

  test('shutdownTimeout is validated', async () => {
    expect(() => new EventEmitter({ shutdownTimeout: -1 })).toThrow(/finite number >= 0/);
    expect(() => new EventEmitter({ shutdownTimeout: Number.NaN })).toThrow(/finite number/);
    @Module({ imports: [EventsModule.forRoot({ shutdownTimeout: Infinity })] })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow(/shutdownTimeout must be a finite number/);
  });

  test('on() after shutdown throws; emit() is a no-op', async () => {
    @Module({ imports: [EventsModule.forRoot()] })
    class M {}
    const app = await start(M);
    const events = app.get(EventEmitter);

    await apps.pop()!.close();
    expect(() => events.on('x', () => {})).toThrow(/closed/);
    expect(events.emit('x')).toBe(false);
  });
});
