import type { SQL } from 'bun';
import { PrismaBunSql } from '../adapter/prisma-bun-sql';
import type { PrismaModuleOptions } from '../interfaces/prisma-module-options.interface';
import type { PrismaClientLike } from '../prisma.types';
import { isClientClass } from './validate-options';

// Keyed by the client, so one that replaces the provider (a test override) is left open
// unless it was registered here too.
const owned = new WeakSet<object>();

/** Whether the module disconnects this client on shutdown. */
export function isOwned(client: object): boolean {
  return owned.has(client);
}

/**
 * Builds (or takes) the client, connects it and, unless `verifyConnection: false`, runs
 * `SELECT 1`, so a bad URL fails boot naming the client. `borrowed` is the SqlModule
 * connection for `sql`.
 */
export async function createClient(
  options: Omit<PrismaModuleOptions, 'name'>,
  borrowed: SQL | undefined,
  name: string,
): Promise<PrismaClientLike> {
  const { client: source, schema, verifyConnection = true } = options;
  let client: PrismaClientLike;

  if (isClientClass(source)) {
    const adapter =
      options.connection !== undefined
        ? new PrismaBunSql(options.connection, { schema })
        : borrowed
          ? new PrismaBunSql(borrowed, { schema })
          : undefined;
    const ctorOptions = adapter ? { ...options.options, adapter } : (options.options ?? {});

    client = new (source as new (o: unknown) => PrismaClientLike)(ctorOptions);
  } else {
    client = source as PrismaClientLike;
  }

  if (options.autoDisconnect ?? isClientClass(source)) owned.add(client);

  try {
    await client.$connect();

    if (verifyConnection) await client.$executeRawUnsafe('SELECT 1');
  } catch (error) {
    if (owned.has(client)) await client.$disconnect().catch(() => {});

    throw new Error(
      `PrismaModule: could not connect the "${name}" client: ${(error as Error).message}`,
      { cause: error },
    );
  }

  return client;
}
