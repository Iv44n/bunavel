import type { DrizzleFactory } from '../drizzle.types';
import type { ClientKind } from './client-kind';

/*
 * The default driver for a client when `drizzle` isn't given, imported on first use. The
 * specifiers stay literal so `bun build` bundles the one the app uses. drizzle-orm v1 added
 * Bun.sql drivers for MySQL and SQLite; 0.x has only Postgres, so those two may not resolve
 * (`@ts-ignore`, not `@ts-expect-error`, which would fail on v1).
 */
function importDriver(kind: ClientKind): Promise<unknown> | undefined {
  switch (kind) {
    case 'postgres':
      return import('drizzle-orm/bun-sql');
    case 'bun-sqlite':
      return import('drizzle-orm/bun-sqlite');
    case 'mysql':
      // @ts-ignore drizzle-orm v1 only
      return import('drizzle-orm/bun-sql/mysql');
    case 'sqlite':
      // @ts-ignore drizzle-orm v1 only
      return import('drizzle-orm/bun-sql/sqlite');
    default:
      return undefined;
  }
}

const NAMES: Partial<Record<ClientKind, string>> = {
  postgres: 'drizzle-orm/bun-sql',
  'bun-sqlite': 'drizzle-orm/bun-sqlite',
  mysql: 'drizzle-orm/bun-sql/mysql',
  sqlite: 'drizzle-orm/bun-sql/sqlite',
};

export async function loadDriver(kind: ClientKind, where: string): Promise<DrizzleFactory> {
  const name = NAMES[kind];

  if (!name)
    throw new Error(
      `${where}: can't pick a Drizzle driver for this client; pass \`drizzle\` (the driver's drizzle())`,
    );

  let mod: { drizzle?: DrizzleFactory };

  try {
    mod = (await importDriver(kind)) as { drizzle?: DrizzleFactory };
  } catch (error) {
    throw new Error(`${where}: could not load ${name}.${hint(kind)}`, { cause: error });
  }

  if (typeof mod?.drizzle !== 'function') throw new Error(`${where}: ${name} has no drizzle()`);

  return mod.drizzle;
}

function hint(kind: ClientKind): string {
  if (kind === 'mysql') return " Drizzle's Bun.sql MySQL driver needs drizzle-orm v1.";

  if (kind === 'sqlite')
    return (
      " Drizzle's Bun.sql SQLite driver needs drizzle-orm v1; on 0.x pass a bun:sqlite" +
      ' Database as `client` (the bun-sqlite driver is picked for it).'
    );

  return ' Is drizzle-orm installed?';
}
