export type Class<T = unknown> = new (...args: never[]) => T;
export type AbstractClass<T = unknown> = abstract new (...args: never[]) => T;

/** A typed token for non-class providers: `new InjectionToken<Config>('Config')`. */
export class InjectionToken<T> {
  declare readonly __type?: T;
  constructor(readonly description: string) {}
  toString(): string {
    return `InjectionToken(${this.description})`;
  }
}

export type Token<T = unknown> = Class<T> | AbstractClass<T> | InjectionToken<T>;

import type { Scope } from './scope';

export type ClassProvider<T = unknown> = {
  provide: Token<T>;
  useClass: Class<T>;
  /** Defaults to the class's `@Injectable({ scope })`, else `Scope.DEFAULT`. */
  scope?: Scope;
};
export type ValueProvider<T = unknown> = { provide: Token<T>; useValue: T };
export type FactoryProvider<T = unknown> = {
  provide: Token<T>;
  useFactory: (...deps: never[]) => T | Promise<T>;
  inject?: Token[];
  /** Request-scoped and transient factories run per request / injection and must be synchronous. */
  scope?: Scope;
};
export type ExistingProvider<T = unknown> = { provide: Token<T>; useExisting: Token<T> };

export type Provider<T = unknown> =
  | Class<T>
  | ClassProvider<T>
  | ValueProvider<T>
  | FactoryProvider<T>
  | ExistingProvider<T>;

export function tokenName(token: Token): string {
  return token instanceof InjectionToken ? token.toString() : token.name || '<anonymous class>';
}
