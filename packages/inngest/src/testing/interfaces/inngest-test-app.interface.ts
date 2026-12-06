import type { Token } from '@bunavel/core';

/** Anything that resolves providers: the app from `Bunavel.create()` or `Test...compile()`. */
export interface InngestTestApp {
  get<T>(token: Token<T>): T;
}
