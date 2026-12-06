import type { Scope } from '../core.constants';
import type { Class, Token } from '../core.types';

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
