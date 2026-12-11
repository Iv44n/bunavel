import type { SQL } from 'bun';
import { InjectionToken, type Provider, type Token } from '@bunavel/core';
import { currentModuleRef } from '@bunavel/core/internal';
import { SqlModule } from '@bunavel/sql';
import type { PrismaModuleOptions } from './interfaces/prisma-module-options.interface';
import { PrismaConnectionManager } from './prisma-connection-manager';
import { PrismaTransactionHost } from './prisma-transaction-host';
import {
  DEFAULT_CONNECTION,
  getConnectionManagerToken,
  getOptionsToken,
  getPrismaToken,
  getTransactionHostToken,
} from './prisma.constants';
import type { PrismaClientLike } from './prisma.types';
import { claimName } from './utils/claim-name';
import { createClient } from './utils/create-client';

/** The `@bunavel/sql` token for `sql: true | 'default' | name`. */
function sqlTokenFor(sql: true | string): Token<SQL> {
  return SqlModule.token(sql === true || sql === DEFAULT_CONNECTION ? undefined : sql);
}

/** The tokens one client exports: the client, its transaction host and its manager. */
export function prismaExports(name: string | undefined): Token[] {
  return [getPrismaToken(name), getTransactionHostToken(name), getConnectionManagerToken(name)];
}

/**
 * The providers of one client. `options` resolves its options (validated); `sql` is the
 * `@bunavel/sql` connection it runs on, when known up front.
 */
export function prismaProviders(
  name: string | undefined,
  options: Provider,
  sql: true | string | undefined,
): Provider[] {
  const label = name ?? DEFAULT_CONNECTION;
  const optionsToken = getOptionsToken(name);
  const clientToken = getPrismaToken(name);

  return [
    options,
    {
      provide: clientToken,
      useFactory: (opts: PrismaModuleOptions, borrowed?: SQL) =>
        createClient(opts, borrowed, label),
      inject: sql === undefined ? [optionsToken] : [optionsToken, sqlTokenFor(sql)],
    },
    {
      provide: getTransactionHostToken(name),
      useFactory: (client: PrismaClientLike) => new PrismaTransactionHost(label, client),
      inject: [clientToken],
    },
    {
      provide: getConnectionManagerToken(name),
      useFactory: (client: PrismaClientLike) => new PrismaConnectionManager(label, client),
      inject: [clientToken],
    },
    // Not exported or injected: claims the name at boot, so two clients can't share one.
    // A class, not a factory: boot builds classes in their module's context.
    {
      provide: new InjectionToken<object>(`PrismaRegistration(${label})`),
      useClass: class PrismaRegistration {
        constructor() {
          claimName(currentModuleRef(), label);
        }
      },
    },
  ];
}
