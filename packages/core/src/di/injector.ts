import type { Token } from '../core.types';
import { RequestScopeRequiredError } from '../errors/request-scope-required.error';
import type { InjectOptions } from '../interfaces/inject-options.interface';
import { tokenName } from '../utils/token-name';
import { ModuleRef, type ProviderRecord } from './module-ref';

// The module whose provider is currently being constructed. `inject()` reads it,
// which is how constructor/field-initializer injection works without
// reflect-metadata or parameter decorators.
let current: ModuleRef | null = null;
/** Tokens being resolved right now, outermost first (for circular dependency errors). */
export const resolving: Token[] = [];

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

/** Runs `fn` (a constructor or factory) with `ref` as the injection context. */
export function runInContext<T>(ref: ModuleRef, fn: () => T): T {
  const prev = current;
  current = ref;
  try {
    return fn();
  } finally {
    current = prev;
  }
}

/** Scope bubbling: r depends on something request-scoped, so it is request-scoped too. */
export function bubble(
  r: ProviderRecord,
  error: RequestScopeRequiredError,
): RequestScopeRequiredError {
  r.requestBound = true;
  r.chain = error.chain;
  return new RequestScopeRequiredError([tokenName(r.token), ...error.chain]);
}

export function circular(token: Token): Error {
  const chain = [...resolving, token].map(tokenName).join(' → ');
  return new Error(`Circular dependency detected: ${chain}`);
}
