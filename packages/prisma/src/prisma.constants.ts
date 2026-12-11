import { InjectionToken } from '@bunavel/core';
import type { PrismaConnectionManager } from './prisma-connection-manager';
import type { PrismaTransactionHost } from './prisma-transaction-host';
import type { PrismaClientLike } from './prisma.types';

/** The name of the client registered without one. */
export const DEFAULT_CONNECTION = 'default';

function tokenCache<T>(label: string): (name?: string) => InjectionToken<T> {
  const tokens = new Map<string, InjectionToken<T>>();

  return (name = DEFAULT_CONNECTION) => {
    let t = tokens.get(name);

    if (!t) tokens.set(name, (t = new InjectionToken<T>(`${label}(${name})`)));

    return t;
  };
}

const clientTokens = tokenCache<PrismaClientLike>('Prisma');
const hostTokens = tokenCache<PrismaTransactionHost<PrismaClientLike>>('PrismaTransactionHost');
const managerTokens = tokenCache<PrismaConnectionManager>('PrismaConnectionManager');
const optionsTokens = tokenCache<unknown>('PrismaModuleOptions');

/**
 * The injection token of a client: `inject(getPrismaToken<PrismaClient>())`, or
 * `getPrismaToken('analytics')` for a named one. The type exists only at compile time.
 */
export function getPrismaToken<P = PrismaClientLike>(name?: string): InjectionToken<P> {
  return clientTokens(name) as unknown as InjectionToken<P>;
}

/** The `PrismaTransactionHost` of a client: `inject(getTransactionHostToken<PrismaClient>())`. */
export function getTransactionHostToken<P = PrismaClientLike>(
  name?: string,
): InjectionToken<PrismaTransactionHost<P>> {
  return hostTokens(name) as unknown as InjectionToken<PrismaTransactionHost<P>>;
}

/** The connection manager of a client (lifecycle and health). */
export function getConnectionManagerToken(name?: string): InjectionToken<PrismaConnectionManager> {
  return managerTokens(name);
}

/** @internal The resolved options of a client (forRootAsync's factory result). */
export function getOptionsToken(name?: string): InjectionToken<unknown> {
  return optionsTokens(name);
}
