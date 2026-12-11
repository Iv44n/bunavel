// DiscoveryService: providers and controllers by metadata key, discoverable decorators on
// classes and methods, scopes, and its use from a module's own explorer.
import { describe, expect, test } from 'bun:test';
import { Bunavel, Controller, DiscoveryService, Get, InjectionToken, Module, Scope } from 'bunavel';

const Job = DiscoveryService.createDecorator<{ every: number }>('Job');
const Marked = DiscoveryService.createDecorator('Marked');
const OWN_KEY = Symbol('own-key');

/** A decorator written by hand on the metadata system, without createDecorator(). */
function Own(value: string) {
  return (_target: unknown, ctx: ClassDecoratorContext) => {
    ctx.metadata[OWN_KEY] = value;
  };
}

describe('DiscoveryService', () => {
  test('getProviders() and getControllers() list every module, filtered by metadata key', async () => {
    @Marked()
    class MarkedService {}
    @Own('hello')
    class OwnService {}
    class PlainService {}
    @Controller('/a')
    @Marked()
    class MarkedController {
      @Get('/')
      get() {
        return 'a';
      }
    }
    @Controller('/b')
    class PlainController {
      @Get('/')
      get() {
        return 'b';
      }
    }
    @Module({ providers: [MarkedService, PlainService], exports: [MarkedService] })
    class Inner {}
    @Module({
      imports: [Inner],
      providers: [OwnService],
      controllers: [MarkedController, PlainController],
    })
    class Root {}

    await using ctx = await Bunavel.createApplicationContext(Root, { logger: false });
    const discovery = ctx.get(DiscoveryService);
    const names = (list: { name: string }[]) => list.map((w) => w.name);

    expect(names(discovery.getProviders())).toEqual(
      expect.arrayContaining(['MarkedService', 'PlainService', 'OwnService']),
    );
    expect(names(discovery.getProviders({ metadataKey: Marked.KEY }))).toEqual(['MarkedService']);
    expect(names(discovery.getProviders({ metadataKey: OWN_KEY }))).toEqual(['OwnService']);
    expect(names(discovery.getControllers())).toEqual(['MarkedController', 'PlainController']);
    expect(names(discovery.getControllers({ metadataKey: Marked.KEY }))).toEqual([
      'MarkedController',
    ]);
    // Restricted to modules.
    expect(names(discovery.getProviders({ include: [Inner] }))).toEqual([
      'MarkedService',
      'PlainService',
    ]);
    const [wrapper] = discovery.getProviders({ metadataKey: Marked.KEY });

    expect(wrapper!.instance).toBe(ctx.get(MarkedService));
    expect(wrapper!.host.type).toBe(Inner);
    expect(wrapper!.scope).toBe(Scope.DEFAULT);
    expect(wrapper!.isController).toBe(false);
    const [controller] = discovery.getControllers({ metadataKey: Marked.KEY });

    expect(controller!.instance).toBeInstanceOf(MarkedController);
    expect(controller!.isController).toBe(true);
  });

  test('getMetadataByDecorator() reads the class and method values, typed', async () => {
    @Marked()
    class Cleanup {
      @Job({ every: 1000 })
      sweep() {}
      @Job({ every: 60_000 })
      compact() {}
      untouched() {}
    }
    @Module({ providers: [Cleanup] })
    class Root {}

    await using ctx = await Bunavel.createApplicationContext(Root, { logger: false });
    const discovery = ctx.get(DiscoveryService);
    const [wrapper] = discovery.getProviders({ metadataKey: Job.KEY });

    expect(wrapper!.name).toBe('Cleanup');
    const every: number | undefined = discovery.getMetadataByDecorator(
      Job,
      wrapper!,
      'sweep',
    )?.every;

    expect(every).toBe(1000);
    expect(discovery.getMetadataByDecorator(Job, wrapper!, 'untouched')).toBeUndefined();
    // Not on the class itself: only on methods.
    expect(discovery.getMetadataByDecorator(Job, wrapper!)).toBeUndefined();
    // A decorator without a value is still found on the class.
    expect(discovery.getProviders({ metadataKey: Marked.KEY }).map((w) => w.name)).toEqual([
      'Cleanup',
    ]);
  });

  test('getDecoratedMethods() finds methods across providers and controllers, inherited ones too', async () => {
    class Base {
      @Job({ every: 1 })
      base() {
        return 'base';
      }
    }
    class Child extends Base {
      @Job({ every: 2 })
      child() {
        return 'child';
      }
    }
    @Controller('/jobs')
    class JobsController {
      @Job({ every: 3 })
      @Get('/')
      list() {
        return 'list';
      }
    }
    @Module({ providers: [Child], controllers: [JobsController] })
    class Root {}

    await using ctx = await Bunavel.createApplicationContext(Root, { logger: false });
    const found = ctx.get(DiscoveryService).getDecoratedMethods(Job);

    expect(
      found.map(({ wrapper, methodName, metadata }) => [wrapper.name, methodName, metadata.every]),
    ).toEqual([
      ['Child', 'base', 1],
      ['Child', 'child', 2],
      ['JobsController', 'list', 3],
    ]);
    // The method runs on the instance.
    const { wrapper, methodName } = found[1]!;
    const instance = wrapper.instance as Record<string | symbol, () => string>;

    expect(instance[methodName]!()).toBe('child');
    // The parent's own metadata isn't touched by the child's.
    const discovery = ctx.get(DiscoveryService);

    expect(discovery.getDecoratedMethods(Job).length).toBe(3);
  });

  test('useValue and useFactory objects are found by their constructor, aliases and shared objects once', async () => {
    @Marked()
    class Client {}
    const shared = new Client();
    const TOKEN = new InjectionToken<Client>('CLIENT');
    const ALIAS = new InjectionToken<Client>('ALIAS');

    @Module({
      providers: [
        { provide: TOKEN, useValue: shared },
        { provide: ALIAS, useExisting: TOKEN },
        { provide: new InjectionToken('bare'), useValue: Object.create(null) },
      ],
      exports: [TOKEN],
    })
    class A {}
    @Module({
      imports: [A],
      providers: [{ provide: new InjectionToken('again'), useFactory: () => shared }],
    })
    class Root {}

    await using ctx = await Bunavel.createApplicationContext(Root, { logger: false });
    const found = ctx.get(DiscoveryService).getProviders({ metadataKey: Marked.KEY });

    expect(found.map((w) => w.name)).toEqual(['InjectionToken(CLIENT)']);
    expect(found[0]!.metatype).toBe(Client);
  });
});
