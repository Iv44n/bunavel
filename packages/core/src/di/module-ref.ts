import { REQUEST, Scope } from '../core.constants';
import type { Class, Token } from '../core.types';
import { RequestScopeRequiredError } from '../errors/request-scope-required.error';
import type { Binding } from '../interfaces/binding.interface';
import type { InjectOptions } from '../interfaces/inject-options.interface';
import type { ModuleContainer } from '../interfaces/module-container.interface';
import type { Provider } from '../interfaces/provider.interface';
import { tokenName } from '../utils/token-name';
import { RequestScope } from './request-scope';

export type ProviderRecord = {
  token: Token;
  provider: Provider;
  host: ModuleRef;
  state: 'pending' | 'resolving' | 'done';
  instance?: unknown;
  /** As declared (provider object, else `@Injectable({ scope })`, else DEFAULT). */
  scope: Scope;
  /**
   * Only exists inside a request: declared Scope.REQUEST, or found at boot to depend on
   * something request-scoped (scope bubbling). Then `chain` says through what.
   */
  requestBound: boolean;
  chain?: string[];
};

export class ModuleRef {
  readonly records = new Map<Token, ProviderRecord>();
  readonly imports: ModuleRef[] = [];
  readonly exportedTokens = new Set<Token>();
  readonly exportedModules: ModuleRef[] = [];
  readonly controllers: Class[] = [];
  private readonly adHoc = new Map<Class, ProviderRecord>();

  constructor(
    readonly type: Class,
    readonly container: ModuleContainer<ModuleRef, ProviderRecord>,
    readonly global: boolean,
  ) {}

  get name(): string {
    return this.type.name;
  }

  /**
   * A provider as this module sees it (its own, its imports' exports, global modules). Throws
   * when nothing provides the token; `{ optional: true }` returns undefined instead.
   */
  get<T>(token: Token<T>, options: InjectOptions & { optional: true }): T | undefined;
  get<T>(token: Token<T>, options?: InjectOptions & { optional?: false }): T;
  get<T>(token: Token<T>, options?: InjectOptions): T | undefined;
  get<T>(token: Token<T>, options?: InjectOptions): T | undefined {
    // Optional dependencies are never auto-mocked: their absence is meaningful.
    const record =
      this.find(token) ?? (options?.optional ? undefined : this.container.mock(token, this));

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
    if (token === REQUEST) return this.container.requestRecord(this);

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
   * it as a provider (controllers, guards, interceptors). Cached per module
   * (unless it is transient). Throws for request-scoped classes: use binding().
   */
  instantiate<T>(cls: Class<T>): T {
    return this.container.resolve(this.find(cls) ?? this.adHocRecord(cls)) as T;
  }

  /**
   * Like instantiate() (or get() for a registered token), but a request-scoped result
   * comes back as a per-request getter instead of an error.
   */
  binding<T>(token: Token<T>): Binding<T> {
    const record = this.find(token) ?? this.adHocRecord(token);

    try {
      return { scoped: false, instance: this.container.resolve(record) as T };
    } catch (error) {
      if (!(error instanceof RequestScopeRequiredError) || !record.requestBound) throw error;
    }

    const container = this.container;

    if (record.scope !== Scope.TRANSIENT) {
      return { scoped: true, get: (scope) => container.resolveIn(scope, record) as T };
    }

    // A transient that bubbled to request scope: one instance per request for this
    // binding (a controller, a gateway connection), not one per call.
    const key = {};

    return {
      scoped: true,
      get(scope) {
        let instance = scope.instances.get(key);

        if (instance === undefined) {
          instance = container.resolveIn(scope, record);
          scope.instances.set(key, instance);
        }

        return instance as T;
      },
    };
  }

  private readonly memo = new Map<Token, Binding<unknown>>();

  /** binding(), computed once per token (controllers: built at boot, reused by routes). */
  bindingOnce<T>(token: Token<T>): Binding<T> {
    let b = this.memo.get(token);

    if (!b) this.memo.set(token, (b = this.binding(token)));

    return b as Binding<T>;
  }

  /**
   * Resolve a token inside a request scope: pass the same scope to share instances, or a new
   * one for fresh instances. Singletons come back as is. An ended scope is refused.
   */
  resolve<T>(token: Token<T>, scope: RequestScope): T {
    if (!(scope instanceof RequestScope)) {
      throw new Error(
        `resolve(${tokenName(token)}) needs a RequestScope: new RequestScope(request)`,
      );
    }

    const record = this.find(token) ?? this.container.mock(token, this) ?? this.adHocRecord(token);

    return this.container.resolveIn(scope, record) as T;
  }

  /**
   * Providers that discovery (instances()) can't see because they aren't singletons:
   * request-scoped (declared or bubbled) or transient. Explorers that look for decorated
   * classes (@Cron, @Policy...) check these and fail boot instead of skipping them.
   */
  nonSingletons(): Array<{ cls: Function; reason: string }> {
    const out: Array<{ cls: Function; reason: string }> = [];

    for (const r of [...this.records.values(), ...this.adHoc.values()]) {
      if (!r.requestBound && r.scope !== Scope.TRANSIENT) continue;

      const p = r.provider;
      const cls = typeof p === 'function' ? p : 'useClass' in p ? p.useClass : undefined;

      if (!cls) continue;

      const reason = !r.requestBound
        ? 'transient'
        : r.chain
          ? `request-scoped (it injects ${r.chain.join(' → ')})`
          : 'request-scoped';

      out.push({ cls, reason });
    }

    return out;
  }

  private adHocRecord(token: Token): ProviderRecord {
    if (typeof token !== 'function') {
      throw new Error(
        `Cannot resolve ${tokenName(token)} in module ${this.name}. ` +
          'Is it listed in providers, or exported by an imported module?',
      );
    }

    const cls = token as Class;
    let record = this.adHoc.get(cls);

    if (!record) {
      const { provider, scope } = this.container.registration(cls, cls);

      if (
        typeof provider === 'object' &&
        'useFactory' in provider &&
        scope !== Scope.REQUEST &&
        scope !== Scope.TRANSIENT
      ) {
        // Singleton factories are awaited during init(); this record is created later.
        throw new Error(
          `overrideProvider(${cls.name}).useFactory(): ${cls.name} is not a provider of any module ` +
            '(it is instantiated on its own, e.g. as a guard), so a factory cannot replace it. Use useValue() or useClass()',
        );
      }

      record = createRecord(cls, provider, this, scope);
      this.adHoc.set(cls, record);
    }

    return record;
  }

  /**
   * @internal The record this module holds for `token`: a provider of its own, or a class it
   * instantiated (a controller, an enhancer). Nothing is created.
   */
  recordOf(token: Token): ProviderRecord | undefined {
    return this.records.get(token) ?? this.adHoc.get(token as Class);
  }

  /**
   * @internal Records of classes this module instantiated without registering them: its
   * controllers, its module class, and enhancers (guards, interceptors, filters...).
   */
  instantiatedRecords(): IterableIterator<ProviderRecord> {
    return this.adHoc.values();
  }

  instances(): unknown[] {
    const out: unknown[] = [];

    for (const r of this.records.values()) if (r.state === 'done') out.push(r.instance);

    for (const r of this.adHoc.values()) if (r.state === 'done') out.push(r.instance);

    return out;
  }
}

export function createRecord(
  token: Token,
  provider: Provider,
  host: ModuleRef,
  scope: Scope,
): ProviderRecord {
  return { token, provider, host, state: 'pending', scope, requestBound: scope === Scope.REQUEST };
}
