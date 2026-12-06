import type { Token } from '@bunavel/core';

/** Called for every dependency no module provides; return undefined to leave it unresolved. */
export type MockFactory = (token: Token) => unknown;
