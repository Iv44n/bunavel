import { getModuleOptions, isDynamicModule, type DynamicModule, type ModuleImport } from './module';
import { InjectionToken, tokenName, type Class, type Provider, type Token } from './tokens';

type ProviderRecord = {
  token: Token;
  provider: Provider;
  host: ModuleRef;
  state: 'pending' | 'resolving' | 'done';
  instance?: unknown;
};

// The module whose provider is currently being constructed. `inject()` reads it,
// which is how constructor/field-initializer injection works without
// reflect-metadata or parameter decorators.
let current: ModuleRef | null = null;
const resolving: Token[] = [];

export interface InjectOptions {
  optional?: boolean;
}

export function inject<T>(token: Token<T>): T;
export function inject<T>(token: Token<T>, options: { optional: true }): T | undefined;
export function inject<T>(token: Token<T>, options?: InjectOptions): T | undefined {
  if (!current) {
    throw new Error(
      `inject(${tokenName(token)}) was called outside an injection context. ` +
        'Call it in a constructor or field initializer of a provider or controller.',
    );
  }
  // Like Nest, the current module itself is injectable (for discovery tooling).
  if (token === ModuleRef) return current as T;
  return current.get(token, options);
}

export class ModuleRef {
  readonly records = new Map<Token, ProviderRecord>();
  readonly imports: ModuleRef[] = [];
  readonly exportedTokens = new Set<Token>();
  readonly exportedModules: ModuleRef[] = [];
  readonly controllers: Class[] = [];
  private readonly adHoc = new Map<Class, unknown>();

  constructor(
    readonly type: Class,
    readonly container: Container,
    readonly global: boolean,
  ) {}

  get name(): string {
    return this.type.name;
  }

  get<T>(token: Token<T>, options?: InjectOptions): T | undefined {
    const record = this.find(token);
    if (!record) {
      if (options?.optional) return undefined;
      throw new Error(
        `Cannot resolve ${tokenName(token)} in module ${this.name}. ` +
          'Is it listed in providers, or exported by an imported module?',
      );
    }
    return this.container.resolve(record) as T;
  }

  /** Lookup order: own providers → exports of imported modules → global modules. */
  find(token: Token): ProviderRecord | undefined {
    return (
      this.records.get(token) ??
      this.findInImports(token, new Set()) ??
      this.container.findGlobal(token, this)
    );
  }

  findExported(token: Token, seen: Set<ModuleRef>): ProviderRecord | undefined {
    if (seen.has(this)) return undefined;
    seen.add(this);
    if (this.exportedTokens.has(token)) {
      return this.records.get(token) ?? this.findInImports(token, seen);
    }
    for (const m of this.exportedModules) {
      const r = m.findExported(token, seen);
      if (r) return r;
    }
    return undefined;
  }

  private findInImports(token: Token, seen: Set<ModuleRef>): ProviderRecord | undefined {
    for (const m of this.imports) {
      const r = m.findExported(token, seen);
      if (r) return r;
    }
    return undefined;
  }

  /**
   * Instantiate a class in this module's injection context without registering
   * it as a provider (controllers, guards, interceptors). Cached per module.
   */
  instantiate<T>(cls: Class<T>): T {
    const registered = this.find(cls);
    if (registered) return this.container.resolve(registered) as T;
    if (this.adHoc.has(cls)) return this.adHoc.get(cls) as T;
    const instance = runInContext(this, () => new cls());
    this.adHoc.set(cls, instance);
    return instance;
  }

  instances(): unknown[] {
    const out: unknown[] = [];
    for (const r of this.records.values()) if (r.state === 'done') out.push(r.instance);
    for (const v of this.adHoc.values()) out.push(v);
    return out;
  }
}

function runInContext<T>(ref: ModuleRef, fn: () => T): T {
  const prev = current;
  current = ref;
  try {
    return fn();
  } finally {
    current = prev;
  }
}

function providerToken(p: Provider): Token {
  return typeof p === 'function' ? p : p.provide;
}

export class Container {
  /** Modules in dependency order (imports before importers). */
  readonly modules: ModuleRef[] = [];
  private readonly byKey = new Map<Class | DynamicModule, ModuleRef>();
  private readonly globals: ModuleRef[] = [];
  private overrides = new Map<Token, Provider>();

  setOverrides(overrides: Map<Token, Provider>): void {
    this.overrides = overrides;
  }

  async scan(root: ModuleImport): Promise<ModuleRef> {
    return this.scanModule(await root, []);
  }

  private async scanModule(entry: Class | DynamicModule, path: string[]): Promise<ModuleRef> {
    const existing = this.byKey.get(entry);
    if (existing) return existing;

    const type = isDynamicModule(entry) ? entry.module : entry;
    const staticOpts = getModuleOptions(type);
    if (!staticOpts && !isDynamicModule(entry)) {
      throw new Error(`${type.name} is not a module. Did you forget @Module()? (path: ${[...path, type.name].join(' → ')})`);
    }
    const dyn = isDynamicModule(entry) ? entry : undefined;
    const opts = {
      imports: [...(staticOpts?.imports ?? []), ...(dyn?.imports ?? [])],
      providers: [...(staticOpts?.providers ?? []), ...(dyn?.providers ?? [])],
      controllers: [...(staticOpts?.controllers ?? []), ...(dyn?.controllers ?? [])],
      exports: [...(staticOpts?.exports ?? []), ...(dyn?.exports ?? [])],
      global: dyn?.global ?? staticOpts?.global ?? false,
    };

    const ref = new ModuleRef(type, this, opts.global);
    this.byKey.set(entry, ref);
    if (ref.global) this.globals.push(ref);

    for (const imp of opts.imports) {
      const resolved = await imp;
      ref.imports.push(await this.scanModule(resolved, [...path, type.name]));
    }

    for (const p of opts.providers) {
      const token = providerToken(p);
      const provider = this.overrides.get(token) ?? p;
      ref.records.set(token, { token, provider, host: ref, state: 'pending' });
    }
    ref.controllers.push(...opts.controllers);

    for (const e of opts.exports) {
      const value = await e;
      if (isDynamicModule(value) || (typeof value === 'function' && getModuleOptions(value as Class))) {
        const key = value as Class | DynamicModule;
        const m = this.byKey.get(key) ?? (isDynamicModule(value) ? this.byKey.get(value.module) : undefined);
        if (!m) throw new Error(`${ref.name} exports module ${tokenNameOf(value)} which it does not import`);
        ref.exportedModules.push(m);
      } else {
        ref.exportedTokens.add(value as Token);
      }
    }

    this.modules.push(ref);
    return ref;
  }

  findGlobal(token: Token, from: ModuleRef): ProviderRecord | undefined {
    for (const g of this.globals) {
      if (g === from) continue;
      const r = g.findExported(token, new Set());
      if (r) return r;
    }
    return undefined;
  }

  /**
   * Resolve every provider. Async factories are awaited first (they declare
   * their deps explicitly), so class providers can then `inject()` their
   * results synchronously.
   */
  async init(): Promise<void> {
    for (const m of this.modules) {
      for (const r of m.records.values()) {
        if (typeof r.provider === 'object' && 'useFactory' in r.provider) await this.resolveAsync(r);
      }
    }
    for (const m of this.modules) {
      for (const r of m.records.values()) this.resolve(r);
    }
  }

  private async resolveAsync(r: ProviderRecord): Promise<unknown> {
    if (r.state === 'done') return r.instance;
    const p = r.provider;
    if (typeof p === 'object' && 'useFactory' in p) {
      if (r.state === 'resolving') throw this.circular(r.token);
      r.state = 'resolving';
      resolving.push(r.token);
      try {
        const deps: unknown[] = [];
        for (const dep of p.inject ?? []) {
          const depRecord = r.host.find(dep);
          if (!depRecord) throw new Error(`Cannot resolve ${tokenName(dep)} (dependency of factory ${tokenName(r.token)}) in module ${r.host.name}`);
          deps.push(await this.resolveAsync(depRecord));
        }
        const factory = p.useFactory as (...args: unknown[]) => unknown;
        r.instance = await factory(...deps);
        r.state = 'done';
        return r.instance;
      } finally {
        resolving.pop();
      }
    }
    return this.resolve(r);
  }

  resolve(r: ProviderRecord): unknown {
    if (r.state === 'done') return r.instance;
    if (r.state === 'resolving') throw this.circular(r.token);
    const p = r.provider;
    if (typeof p === 'object' && 'useFactory' in p) {
      throw new Error(
        `${tokenName(r.token)} is a factory provider that has not been resolved yet. ` +
          'Factory providers resolve before class providers. Is something injecting it during module scanning?',
      );
    }
    r.state = 'resolving';
    resolving.push(r.token);
    try {
      if (typeof p === 'function') r.instance = runInContext(r.host, () => new p());
      else if ('useClass' in p) r.instance = runInContext(r.host, () => new p.useClass());
      else if ('useValue' in p) r.instance = p.useValue;
      else r.instance = r.host.get(p.useExisting);
      r.state = 'done';
      return r.instance;
    } catch (err) {
      r.state = 'pending';
      throw err;
    } finally {
      resolving.pop();
    }
  }

  private circular(token: Token): Error {
    const chain = [...resolving, token].map(tokenName).join(' → ');
    return new Error(`Circular dependency detected: ${chain}`);
  }
}

function tokenNameOf(v: unknown): string {
  if (typeof v === 'function') return v.name;
  if (isDynamicModule(v)) return v.module.name;
  if (v instanceof InjectionToken) return v.toString();
  return String(v);
}
