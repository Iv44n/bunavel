import type { SQL } from 'bun';
import { InjectionToken, type Provider, type Token } from '@bunavel/core';
import { currentModuleRef } from '@bunavel/core/internal';
import { SqlModule } from '@bunavel/sql';
import {
  DEFAULT_CONNECTION,
  getConnectionManagerToken,
  getDrizzleToken,
  getOptionsToken,
  getTransactionHostToken,
} from './drizzle.constants';
import { DrizzleConnectionManager } from './drizzle-connection-manager';
import { DrizzleTransactionHost } from './drizzle-transaction-host';
import type { DrizzleDatabase } from './drizzle.types';
import type { DrizzleModuleOptions } from './interfaces/drizzle-module-options.interface';
import { claimName } from './utils/claim-name';
import { createDatabase } from './utils/create-database';

/** The `@bunavel/sql` token for `sql: true | 'default' | name`. */
export function sqlTokenFor(sql: true | string): Token<SQL> {
  return SqlModule.token(sql === true || sql === DEFAULT_CONNECTION ? undefined : sql);
}

/** The tokens one database exports: the database, its transaction host and its manager. */
export function drizzleExports(name: string | undefined): Token[] {
  return [getDrizzleToken(name), getTransactionHostToken(name), getConnectionManagerToken(name)];
}

/**
 * The providers of one database. `options` resolves its options (validated); `sql` is the
 * `@bunavel/sql` connection it borrows, when known up front.
 */
export function drizzleProviders(
  name: string | undefined,
  options: Provider,
  sql: true | string | undefined,
): Provider[] {
  const label = name ?? DEFAULT_CONNECTION;
  const optionsToken = getOptionsToken(name);
  const dbToken = getDrizzleToken(name);

  return [
    options,
    {
      provide: dbToken,
      useFactory: (opts: DrizzleModuleOptions, borrowed?: SQL) =>
        createDatabase(opts, borrowed, label),
      inject: sql === undefined ? [optionsToken] : [optionsToken, sqlTokenFor(sql)],
    },
    {
      provide: getTransactionHostToken(name),
      useFactory: (db: DrizzleDatabase, opts: DrizzleModuleOptions) =>
        new DrizzleTransactionHost(label, db, { acquireTimeout: opts.acquireTimeout }),
      inject: [dbToken, optionsToken],
    },
    {
      provide: getConnectionManagerToken(name),
      useFactory: (db: DrizzleDatabase) => new DrizzleConnectionManager(label, db),
      inject: [dbToken],
    },
    // Not exported or injected: claims the name at boot, so two databases can't share one.
    // A class, not a factory: boot builds classes in their module's context.
    {
      provide: new InjectionToken<object>(`DrizzleRegistration(${label})`),
      useClass: class DrizzleRegistration {
        constructor() {
          claimName(currentModuleRef(), label);
        }
      },
    },
  ];
}
