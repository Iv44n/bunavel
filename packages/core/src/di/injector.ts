import { REQUEST, Scope } from '../core.constants';
import type { Token } from '../core.types';
import { RequestScopeRequiredError } from '../errors/request-scope-required.error';
import type { InjectOptions } from '../interfaces/inject-options.interface';
import { hasDestroyHook } from '../utils/has-destroy-hook';
import { ownsInstance } from '../utils/owns-instance';
import { tokenName } from '../utils/token-name';
import { ContainerMocker } from './mocker';
import { createRecord, ModuleRef, type ProviderRecord } from './module-ref';
import type { RequestScope } from './request-scope';

// The module whose provider is currently being constructed. `inject()` reads it,
// which is how constructor/field-initializer injection works without
// reflect-metadata or parameter decorators.
let current: ModuleRef | null = null;
// The request whose instances are being built (null at boot and for singletons).
// Constructors are synchronous, so a plain variable is enough: no AsyncLocalStorage.
let currentScope: RequestScope | null = null;
export const resolving: Token[] = [];
// Request-scoped and transient records under construction (circular dependency check).
const constructing = new Set<ProviderRecord>();

/** Thrown when a class injects a factory provider that hasn't been awaited yet. */
export class PendingFactoryError extends Error {
  constructor(readonly record: ProviderRecord) {
    super(
      `${tokenName(record.token)} is a factory provider that has not been resolved yet. ` +
        'It was injected outside module initialization (e.g. from a constructor running after boot).',
    );
  }
}

/**
 * Resolve a dependency from the module being constructed. Call it in field
 * initializers or at the top of a constructor, before any side effects
 * (subscriptions, timers): if the token is an async factory that isn't ready
 * yet, construction is retried once it is, and anything done before the
 * inject() call would happen twice.
 */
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

/**
 * @internal The module whose provider is being constructed right now, or null outside an
 * injection context. Lets decorators bind an instance to its app without throwing.
 */
export function currentModuleRef(): ModuleRef | null {
  return current;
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

/**
 * Builds instances: the synchronous resolution path (singletons, request-scoped and
 * transient records) and the injection context `inject()` reads.
 */
export abstract class Injector extends ContainerMocker {
  /**
   * REQUEST is a built-in request-scoped provider visible from every module, so it bubbles
   * like any other (classes, factory `inject: [REQUEST]`, aliases).
   * @internal
   */
  requestRecord(host: ModuleRef): ProviderRecord {
    return (this.request ??= createRecord(
      REQUEST,
      { provide: REQUEST, useFactory: () => currentScope?.request },
      host,
      Scope.REQUEST,
    ));
  }

  resolve(r: ProviderRecord): unknown {
    if (r.state === 'done') return r.instance;
    if (r.requestBound) return this.resolveScoped(r);
    if (r.scope === Scope.TRANSIENT) return this.construct(r, currentScope);
    if (r.state === 'resolving') throw this.circular(r.token);
    const p = r.provider;
    if (typeof p === 'object' && 'useFactory' in p) throw new PendingFactoryError(r);
    r.state = 'resolving';
    resolving.push(r.token);
    // A singleton never captures a request's instances, even if first built during one.
    const scope = currentScope;
    currentScope = null;
    let bound: RequestScopeRequiredError;
    try {
      r.instance = this.create(r);
      r.state = 'done';
      this.track(r.instance);
      return r.instance;
    } catch (err) {
      r.state = 'pending';
      if (!(err instanceof RequestScopeRequiredError)) throw err;
      bound = this.bubble(r, err);
    } finally {
      currentScope = scope;
      resolving.pop();
    }
    // It needs a request after all: build it in this one, if there is one.
    if (scope) return this.resolveScoped(r);
    throw bound;
  }

  /** Resolve a record as part of `scope` (one request). */
  resolveIn(scope: RequestScope, r: ProviderRecord): unknown {
    if (r.state === 'done') return r.instance;
    if (scope.ended)
      throw new Error(`Cannot resolve ${tokenName(r.token)}: its request scope has ended`);
    // Already built for this request (the common case for stand-ins called per request).
    const hit = scope.instances.get(r);
    if (hit !== undefined) return hit;
    const prev = currentScope;
    currentScope = scope;
    try {
      return this.resolve(r);
    } finally {
      currentScope = prev;
    }
  }

  /** Scope bubbling: r depends on something request-scoped, so it is request-scoped too. */
  protected bubble(r: ProviderRecord, error: RequestScopeRequiredError): RequestScopeRequiredError {
    r.requestBound = true;
    r.chain = error.chain;
    return new RequestScopeRequiredError([tokenName(r.token), ...error.chain]);
  }

  private resolveScoped(r: ProviderRecord): unknown {
    const scope = currentScope;
    if (!scope) throw new RequestScopeRequiredError([tokenName(r.token), ...(r.chain ?? [])]);
    if (r.scope === Scope.TRANSIENT) return this.construct(r, scope);
    const instances = scope.instances;
    const hit = instances.get(r);
    if (hit !== undefined || instances.has(r)) return hit;
    const instance = this.construct(r, scope);
    instances.set(r, instance);
    return instance;
  }

  /** A new instance of a request-scoped or transient record, owned by `scope` if given. */
  private construct(r: ProviderRecord, scope: RequestScope | null): unknown {
    if (constructing.has(r)) throw this.circular(r.token);
    constructing.add(r);
    resolving.push(r.token);
    try {
      const instance = this.create(r);
      if (!scope) {
        if (this.trackTransients) this.track(instance);
      } else if (ownsInstance(r.provider) && hasDestroyHook(instance)) {
        (scope.destroyable ??= []).push(instance);
      }
      return instance;
    } catch (error) {
      // A transient built at boot that needs a request: it (and its consumer) bubble up.
      if (!scope && error instanceof RequestScopeRequiredError) throw this.bubble(r, error);
      throw error;
    } finally {
      constructing.delete(r);
      resolving.pop();
    }
  }

  private create(r: ProviderRecord): unknown {
    const p = r.provider;
    if (typeof p === 'function') return runInContext(r.host, () => new p());
    if ('useClass' in p) return runInContext(r.host, () => new p.useClass());
    if ('useValue' in p) return p.useValue;
    if ('useExisting' in p) return r.host.get(p.useExisting);
    // Only request-scoped and transient factories get here (singletons are awaited at boot).
    const deps = (p.inject ?? []).map((dep) => r.host.get(dep));
    const factory = p.useFactory as (...args: unknown[]) => unknown;
    // In the host module's context, so inject() inside the factory body works too.
    const out = runInContext(r.host, () => factory(...deps));
    if (out instanceof Promise) {
      throw new Error(
        `${tokenName(r.token)} is a ${r.requestBound ? 'request-scoped' : 'transient'} factory and returned a Promise. ` +
          'It runs on every request (or injection), so it must be synchronous: move the async part into a singleton factory and inject that',
      );
    }
    return out;
  }

  protected circular(token: Token): Error {
    const chain = [...resolving, token].map(tokenName).join(' → ');
    return new Error(`Circular dependency detected: ${chain}`);
  }
}
