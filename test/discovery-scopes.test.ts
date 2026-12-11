// DiscoveryService: scopes, injection and overrides, primitives, module classes and
// enhancers, and the schedule module built on it.
import { describe, expect, test } from 'bun:test';
import {
  Bunavel,
  DiscoveryService,
  Injectable,
  InjectionToken,
  Module,
  REQUEST,
  Scope,
  UseGuards,
  Controller,
  Get,
  inject,
  type CanActivate,
} from 'bunavel';
import { Interval, ScheduleModule } from 'bunavel/schedule';
import { Test, request } from 'bunavel/testing';

const Job = DiscoveryService.createDecorator<{ every: number }>('Job');
const Marked = DiscoveryService.createDecorator('Marked');

describe('DiscoveryService: scopes and injection', () => {
  test('request-scoped and transient providers come back without an instance, with their scope', async () => {
    @Marked()
    @Injectable({ scope: Scope.REQUEST })
    class PerRequest {}
    @Marked()
    class Bubbled {
      readonly req = inject(REQUEST);
    }
    @Marked()
    @Injectable({ scope: Scope.TRANSIENT })
    class Fresh {}
    @Module({ providers: [PerRequest, Bubbled, Fresh] })
    class Root {}

    await using ctx = await Bunavel.createApplicationContext(Root, { logger: false });
    const found = ctx.get(DiscoveryService).getProviders({ metadataKey: Marked.KEY });

    expect(found.map((w) => [w.name, w.scope, w.instance])).toEqual([
      ['PerRequest', 'request', undefined],
      ['Bubbled', 'request', undefined],
      ['Fresh', 'transient', undefined],
    ]);
    expect(found[1]!.requestChain).toEqual(['InjectionToken(REQUEST)']);
  });

  test('is injectable in providers and factories, and one per app', async () => {
    const VIA_FACTORY = new InjectionToken<DiscoveryService>('viaFactory');

    class Explorer {
      readonly discovery = inject(DiscoveryService);
    }
    @Module({
      providers: [
        Explorer,
        {
          provide: VIA_FACTORY,
          inject: [DiscoveryService],
          useFactory: (d: DiscoveryService) => d,
        },
      ],
    })
    class Root {}

    await using ctx = await Bunavel.createApplicationContext(Root, { logger: false });
    const discovery = ctx.get(DiscoveryService);

    expect(ctx.get(Explorer).discovery).toBe(discovery);
    expect(ctx.get(VIA_FACTORY)).toBe(discovery);
    await using other = await Bunavel.createApplicationContext(Root, { logger: false });
    expect(other.get(DiscoveryService)).not.toBe(discovery);
  });

  test('a module builds its own explorer on it: an onApplicationBootstrap registry', async () => {
    const Command = DiscoveryService.createDecorator<string>('Command');
    const ran: string[] = [];

    class Commands {
      private readonly discovery = inject(DiscoveryService);
      readonly table = new Map<string, () => unknown>();
      onModuleInit() {
        for (const { wrapper, methodName, metadata } of this.discovery.getDecoratedMethods(
          Command,
        )) {
          const instance = wrapper.instance as Record<string | symbol, () => unknown>;

          this.table.set(metadata, () => instance[methodName]!.call(instance));
        }
      }
    }
    class Greeter {
      @Command('hello')
      hello() {
        ran.push('hello');
      }
    }
    @Module({ providers: [Commands, Greeter] })
    class Root {}

    await using ctx = await Bunavel.createApplicationContext(Root, { logger: false });
    ctx.get(Commands).table.get('hello')!();
    expect(ran).toEqual(['hello']);
  });

  test('works in a testing module, with overrides', async () => {
    @Marked()
    class Real {}
    class Fake {}
    @Module({ providers: [Real] })
    class Root {}

    const moduleRef = await Test.createTestingModule({ imports: [Root] })
      .overrideProvider(Real)
      .useClass(Fake)
      .compile();
    // The override's class is what discovery reads.
    const discovery = moduleRef.get(DiscoveryService);

    expect(discovery.getProviders({ metadataKey: Marked.KEY })).toEqual([]);
    expect(discovery.getProviders({ include: [Root] }).map((w) => w.metatype)).toEqual([Fake]);
    await moduleRef.close();
  });

  test('a discoverable decorator refuses static and private methods', () => {
    expect(() => {
      class Bad {
        @Job({ every: 1 })
        static run() {}
      }

      return Bad;
    }).toThrow(/static method run/);
    expect(() => {
      class Bad {
        @Job({ every: 1 })
        // oxlint-disable-next-line no-unused-private-class-members -- only decorated, never called
        #run() {}
      }

      return Bad;
    }).toThrow(/private method #run/);
  });
});

describe('DiscoveryService: values, module classes and enhancers', () => {
  test('primitive values are never collapsed: two providers worth 3000 are two', async () => {
    const PORT = new InjectionToken<number>('PORT');
    const TIMEOUT = new InjectionToken<number>('TIMEOUT');

    @Module({
      providers: [
        { provide: PORT, useValue: 3000 },
        { provide: TIMEOUT, useValue: 3000 },
      ],
    })
    class Root {}
    await using ctx = await Bunavel.createApplicationContext(Root, { logger: false });
    expect(
      ctx
        .get(DiscoveryService)
        .getProviders()
        .map((w) => w.name),
    ).toEqual(expect.arrayContaining(['InjectionToken(PORT)', 'InjectionToken(TIMEOUT)']));
  });

  test('includeModuleClasses and includeEnhancers add module classes and built guards', async () => {
    @Marked()
    class Guard implements CanActivate {
      canActivate() {
        return true;
      }
    }
    @Controller('/g')
    @UseGuards(Guard)
    class C {
      @Get('/')
      get() {
        return 'ok';
      }
    }
    @Marked()
    @Module({ controllers: [C] })
    class Root {}
    const app = await Test.createTestingModule(Root).compile();

    await app.init();
    const discovery = app.get(DiscoveryService);
    const names = (opts: object) =>
      discovery.getProviders({ metadataKey: Marked.KEY, ...opts }).map((w) => w.name);

    expect(names({})).toEqual([]);
    expect(names({ includeModuleClasses: true })).toEqual(['Root']);
    expect(names({ includeEnhancers: true })).toEqual(['Guard']);
    await app.close();
  });

  test('the schedule module still runs jobs on module classes and guards', async () => {
    const ticks: string[] = [];

    class Guard implements CanActivate {
      @Interval(10)
      tick() {
        ticks.push('guard');
      }
      canActivate() {
        return true;
      }
    }
    @Controller('/g')
    @UseGuards(Guard)
    class C {
      @Get('/')
      get() {
        return 'ok';
      }
    }
    @Module({ imports: [ScheduleModule.forRoot()], controllers: [C] })
    class Root {
      @Interval(10)
      tick() {
        ticks.push('module');
      }
    }
    const app = await Test.createTestingModule(Root).compile();

    await request(app).get('/g').expect(200);
    await Bun.sleep(40);
    await app.close();
    expect(ticks).toContain('module');
    expect(ticks).toContain('guard');
  });

  test('a job on a transient class fails boot with advice that fits', async () => {
    @Injectable({ scope: Scope.TRANSIENT })
    class Nightly {
      @Interval(1000)
      run() {}
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [Nightly] })
    class Root {}
    await expect(Bunavel.createApplicationContext(Root, { logger: false })).rejects.toThrow(
      'Nightly is transient. Scheduled jobs need a singleton: move the job to a singleton class (not Scope.TRANSIENT)',
    );
  });
});
