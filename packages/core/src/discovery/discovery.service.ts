import '../polyfills/symbol-metadata';
import type { Class } from '../core.types';
import {
  createDiscoverableDecorator,
  decoratedMethods,
} from '../decorators/discoverable.decorator';
import type { ModuleRef, ProviderRecord } from '../di/module-ref';
import type {
  DecoratedMethod,
  DiscoverableDecorator,
  DiscoveryOptions,
  InstanceWrapper,
} from '../interfaces/discovery.interface';
import { isDynamicModule } from '../utils/is-dynamic-module';
import { RecordWrapper } from './instance-wrapper';

/** Whether `metatype` carries metadata under `key`, on the class or on one of its methods. */
function hasMetadata(metatype: Class | undefined, key: symbol | string): boolean {
  const meta = metatype?.[Symbol.metadata];

  if (!meta) return false;

  // `in`: a decorator given no value still marks the class (inherited metadata counts too).
  return key in meta || (decoratedMethods(metatype, key)?.size ?? 0) > 0;
}

/**
 * Finds the app's providers and controllers, and what decorators say about them: for modules
 * that act on decorated classes or methods (handlers, jobs, listeners). Inject it anywhere:
 *
 *   const Report = DiscoveryService.createDecorator<{ name: string }>();
 *
 *   class Reports {
 *     private readonly discovery = inject(DiscoveryService);
 *     onApplicationBootstrap() {
 *       for (const { wrapper, methodName, metadata } of this.discovery.getDecoratedMethods(Report))
 *         this.register(metadata.name, wrapper.instance, methodName);
 *     }
 *   }
 *
 * Every provider is built before the first onModuleInit hook runs, so look from a hook (or
 * later): `instance` is undefined before that, and always for request-scoped and transient
 * providers, which have no single instance (check `scope` to fail boot instead of skipping one).
 */
export class DiscoveryService {
  /** @internal Injected (`inject(DiscoveryService)`), not built by hand. */
  constructor(private readonly container: { readonly modules: readonly ModuleRef[] }) {}

  /**
   * A decorator whose metadata discovery can query, typed by the value it takes:
   *
   *   const Job = DiscoveryService.createDecorator<{ every: number }>();
   *   class Cleanup { @Job({ every: 60_000 }) run() {} }
   *   discovery.getProviders({ metadataKey: Job.KEY });
   */
  static createDecorator<T = undefined>(description?: string): DiscoverableDecorator<T> {
    return createDiscoverableDecorator<T>(description);
  }

  /**
   * Every module's providers, in module order (imports first). Aliases (`useExisting`) are left
   * out, and an object registered in several modules comes back once. With
   * `includeModuleClasses` and `includeEnhancers`, module class instances and the guards,
   * interceptors and filters the app built come too.
   */
  getProviders(options: DiscoveryOptions = {}): InstanceWrapper[] {
    const out: InstanceWrapper[] = [];
    const seen = new Set<unknown>();
    const key = options.metadataKey;

    const add = (mod: ModuleRef, record: ProviderRecord) => {
      const wrapper = new RecordWrapper(record.token, mod, record, false);
      const instance = wrapper.instance;

      // Only objects are one thing in several places (3000 and 3000 are two providers).
      if ((typeof instance === 'object' && instance !== null) || typeof instance === 'function') {
        if (seen.has(instance)) return;

        seen.add(instance);
      }

      if (key !== undefined && !hasMetadata(wrapper.metatype, key)) return;

      out.push(wrapper);
    };

    for (const mod of this.modulesOf(options)) {
      for (const record of mod.records.values()) {
        const p = record.provider;

        if (typeof p === 'object' && 'useExisting' in p) continue;

        add(mod, record);
      }

      if (!options.includeModuleClasses && !options.includeEnhancers) continue;

      const controllers = new Set<unknown>(mod.controllers);

      for (const record of mod.instantiatedRecords()) {
        if (controllers.has(record.token) || mod.records.has(record.token)) continue;

        const isModule = record.token === mod.type;

        if (isModule ? options.includeModuleClasses : options.includeEnhancers) add(mod, record);
      }
    }

    return out;
  }

  /** Every module's controllers, in module order. */
  getControllers(options: DiscoveryOptions = {}): InstanceWrapper[] {
    const out: InstanceWrapper[] = [];
    const key = options.metadataKey;

    for (const mod of this.modulesOf(options)) {
      for (const cls of mod.controllers) {
        if (key !== undefined && !hasMetadata(cls, key)) continue;

        out.push(new RecordWrapper(cls, mod, mod.recordOf(cls), true));
      }
    }

    return out;
  }

  /**
   * What `decorator` was given on the wrapper's class, or on its method `methodName`;
   * undefined where it isn't (or the provider's class isn't known yet).
   */
  getMetadataByDecorator<T>(
    decorator: DiscoverableDecorator<T>,
    wrapper: InstanceWrapper,
    methodName?: string | symbol,
  ): T | undefined {
    const metatype = wrapper.metatype;

    if (methodName !== undefined)
      return decoratedMethods(metatype, decorator.KEY)?.get(methodName) as T | undefined;

    return metatype?.[Symbol.metadata]?.[decorator.KEY] as T | undefined;
  }

  /**
   * Every method `decorator` is on, across providers and controllers (providers first), with
   * the value it was given. Call `wrapper.instance[methodName]` on a singleton.
   */
  getDecoratedMethods<T>(
    decorator: DiscoverableDecorator<T>,
    options: Omit<DiscoveryOptions, 'metadataKey'> = {},
  ): DecoratedMethod<T>[] {
    const out: DecoratedMethod<T>[] = [];
    const scoped = { ...options, metadataKey: decorator.KEY };

    for (const wrapper of [...this.getProviders(scoped), ...this.getControllers(scoped)]) {
      const methods = decoratedMethods(wrapper.metatype, decorator.KEY);

      if (!methods) continue;

      for (const [methodName, metadata] of methods)
        out.push({ wrapper, methodName, metadata: metadata as T });
    }

    return out;
  }

  private modulesOf(options: DiscoveryOptions): readonly ModuleRef[] {
    const include = options.include;

    if (!include) return this.container.modules;

    const types = new Set(include.map((m) => (isDynamicModule(m) ? m.module : m)));

    return this.container.modules.filter((m) => types.has(m.type));
  }
}
