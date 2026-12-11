import type { Class, Token } from '../core.types';
import type { DynamicModule, ModuleImport } from '../interfaces/module-options.interface';
import { getModuleOptions } from '../utils/get-module-options';
import { isDynamicModule } from '../utils/is-dynamic-module';
import { providerToken } from '../utils/provider-token';
import { tokenNameOf } from '../utils/token-name-of';
import { createRecord, ModuleRef, type ProviderRecord } from './module-ref';
import type { TestingOverrides } from './testing-overrides';

/**
 * Reads @Module() metadata into ModuleRefs: imports, providers (after testing overrides),
 * controllers and exports. Each module is scanned once, however many modules import it.
 */
export class DependenciesScanner {
  private readonly byKey = new Map<Class | DynamicModule, ModuleRef>();
  private readonly globals: ModuleRef[] = [];

  /** `container`: what each ModuleRef holds; scanned modules are added to its `modules`. */
  constructor(
    private readonly container: ModuleRef['container'],
    private readonly testing: TestingOverrides,
  ) {}

  /** `created`, if given, gets every module this scan reads for the first time. */
  async scan(root: ModuleImport, created?: ModuleRef[]): Promise<ModuleRef> {
    return this.scanModule(await this.testing.substitute(root), [], created);
  }

  /** Drops modules a failed lazy load scanned, so a retry reads them afresh. */
  forget(refs: ReadonlySet<ModuleRef>): void {
    for (const [key, ref] of this.byKey) if (refs.has(ref)) this.byKey.delete(key);

    const drop = <T>(list: T[], has: (item: T) => boolean) => {
      for (let i = list.length - 1; i >= 0; i--) if (has(list[i]!)) list.splice(i, 1);
    };

    drop(this.globals, (g) => refs.has(g));
    drop(this.container.modules, (m) => refs.has(m));
  }

  private async scanModule(
    entry: Class | DynamicModule,
    path: string[],
    created: ModuleRef[] | undefined,
  ): Promise<ModuleRef> {
    const existing = this.byKey.get(entry);

    if (existing) return existing;

    const type = isDynamicModule(entry) ? entry.module : entry;
    const staticOpts = getModuleOptions(type);

    if (!staticOpts && !isDynamicModule(entry)) {
      throw new Error(
        `${type.name} is not a module. Did you forget @Module()? (path: ${[...path, type.name].join(' → ')})`,
      );
    }

    const dyn = isDynamicModule(entry) ? entry : undefined;
    const opts = {
      imports: [...(staticOpts?.imports ?? []), ...(dyn?.imports ?? [])],
      providers: [...(staticOpts?.providers ?? []), ...(dyn?.providers ?? [])],
      controllers: [...(staticOpts?.controllers ?? []), ...(dyn?.controllers ?? [])],
      exports: [...(staticOpts?.exports ?? []), ...(dyn?.exports ?? [])],
      global: dyn?.global ?? staticOpts?.global ?? false,
    };

    const ref = new ModuleRef(type, this.container, opts.global);

    this.byKey.set(entry, ref);
    created?.push(ref);

    if (ref.global) this.globals.push(ref);

    // Imports an override swapped, with the type they replaced: `exports: [Original]` then
    // re-exports the replacement. Per module, since overrides match one dynamic module object.
    const swappedFrom = new Map<ModuleRef, Class>();

    for (const imp of opts.imports) {
      const original = await imp;
      const resolved = await this.testing.substitute(imp);
      const imported = await this.scanModule(resolved, [...path, type.name], created);

      ref.imports.push(imported);

      if (resolved !== original) {
        swappedFrom.set(imported, isDynamicModule(original) ? original.module : original);
      }
    }

    for (const p of opts.providers) {
      const token = providerToken(p);
      const { provider, scope } = this.testing.registration(token, p);

      ref.records.set(token, createRecord(token, provider, ref, scope));
    }

    ref.controllers.push(...opts.controllers);

    for (const e of opts.exports) {
      const exported = await e;
      // A replaced dynamic module (overrides.modules, keyed by the object or the promise the
      // list holds) is exported as its replacement.
      const replacement = isDynamicModule(exported)
        ? this.testing.exportReplacement(e, exported)
        : undefined;
      const value = replacement === undefined ? exported : await replacement;

      if (
        isDynamicModule(value) ||
        (typeof value === 'function' && getModuleOptions(value as Class))
      ) {
        const key = value as Class | DynamicModule;
        // A class export also matches an imported dynamic module of that class (exports: [ConfigModule]
        // after imports: [ConfigModule.forRoot()]).
        // Prefer this module's own imports, so a static registration of the same class
        // elsewhere can't shadow the dynamic instance this module actually imported.
        // `exports: [Original]` also matches an import an override swapped for another module.
        const matches = ref.imports.filter((i) =>
          isDynamicModule(value)
            ? i === this.byKey.get(key)
            : i.type === value || swappedFrom.get(i) === value,
        );
        const fallback = this.byKey.get(key);

        if (matches.length === 0 && fallback) matches.push(fallback);

        if (matches.length === 0)
          throw new Error(
            `${ref.name} exports module ${tokenNameOf(value)} which it does not import`,
          );

        ref.exportedModules.push(...matches);
      } else {
        ref.exportedTokens.add(value as Token);
      }
    }

    this.container.modules.push(ref);

    return ref;
  }

  /** The module scanned for `entry`: the same class, or the same DynamicModule object. */
  moduleFor(entry: Class | DynamicModule): ModuleRef | undefined {
    return this.byKey.get(entry);
  }

  findGlobal(token: Token, from: ModuleRef): ProviderRecord | undefined {
    for (const g of this.globals) {
      if (g === from) continue;

      const r = g.findExported(token, new Set());

      if (r) return r;
    }

    return undefined;
  }
}
