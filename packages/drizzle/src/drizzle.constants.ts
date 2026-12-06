import { InjectionToken } from '@bunavel/core';
import type { DrizzleConnectionManager } from './drizzle-connection-manager';
import type { DrizzleTransactionHost } from './drizzle-transaction-host';
import type { DrizzleDatabase } from './drizzle.types';

/** The name of the database registered without one. */
export const DEFAULT_CONNECTION = 'default';

function tokenCache<T>(label: string): (name?: string) => InjectionToken<T> {
  const tokens = new Map<string, InjectionToken<T>>();
  return (name = DEFAULT_CONNECTION) => {
    let t = tokens.get(name);
    if (!t) tokens.set(name, (t = new InjectionToken<T>(`${label}(${name})`)));
    return t;
  };
}

const dbTokens = tokenCache<DrizzleDatabase>('Drizzle');
const hostTokens = tokenCache<DrizzleTransactionHost<DrizzleDatabase>>('DrizzleTransactionHost');
const managerTokens = tokenCache<DrizzleConnectionManager>('DrizzleConnectionManager');
const optionsTokens = tokenCache<unknown>('DrizzleModuleOptions');

/**
 * The injection token of a database, as in `@nestjs/drizzle`: `inject(getDrizzleToken())`,
 * or `getDrizzleToken('analytics')` for a named one. Type it with your database:
 * `getDrizzleToken<Db>()`. The type exists only at compile time.
 */
export function getDrizzleToken<D = DrizzleDatabase>(name?: string): InjectionToken<D> {
  return dbTokens(name) as unknown as InjectionToken<D>;
}

/** The `DrizzleTransactionHost` of a database: `inject(getTransactionHostToken<Db>())`. */
export function getTransactionHostToken<D = DrizzleDatabase>(
  name?: string,
): InjectionToken<DrizzleTransactionHost<D>> {
  return hostTokens(name) as unknown as InjectionToken<DrizzleTransactionHost<D>>;
}

/** The connection manager of a database (lifecycle and health). */
export function getConnectionManagerToken(name?: string): InjectionToken<DrizzleConnectionManager> {
  return managerTokens(name);
}

/** @internal The resolved options of a database (forRootAsync's factory result). */
export function getOptionsToken(name?: string): InjectionToken<unknown> {
  return optionsTokens(name);
}
