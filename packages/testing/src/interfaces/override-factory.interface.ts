import type { Token } from '@bunavel/core';

/** The values a factory's `inject` tokens resolve to, in order. */
export type InjectedValues<D extends readonly Token[]> = {
  [K in keyof D]: D[K] extends Token<infer U> ? U : never;
};

/** `useFactory({ factory, inject })`, as in Nest: `inject` tokens become the factory's arguments. */
export interface OverrideFactory<T, D extends readonly Token[]> {
  factory: (...deps: InjectedValues<D>) => T | Promise<T>;
  inject?: D;
}
