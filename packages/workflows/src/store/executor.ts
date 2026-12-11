import { Database } from 'bun:sqlite';
import type { SQL } from 'bun';
import { unwrapSql } from '@bunavel/sql';
import { WorkflowTransactionRequiredError } from '../errors';

/**
 * @internal Runs raw SQL (the dialect's placeholders) in a transaction of the app's: what
 * `start({ transaction })` and `signal({ transaction })` write through. `read` statements
 * return rows; writes return none.
 */
export interface RawExecutor {
  run(text: string, params: unknown[], read?: boolean): Promise<Array<Record<string, unknown>>>;
}

/** Bun gives only `sql.begin()` (and savepoint) handles a `savepoint()` method. */
export function isBunTransaction(client: unknown): client is SQL {
  return (
    typeof client === 'function' &&
    typeof (client as { savepoint?: unknown }).savepoint === 'function'
  );
}

/** A Bun SQL client or transaction as an executor. */
export function bunExecutor(sql: SQL): RawExecutor {
  return {
    run: async (text, params) => [...(await sql.unsafe(text, params as never[]))] as never,
  };
}

interface PrismaLike {
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
  $queryRawUnsafe(query: string, ...values: unknown[]): Promise<unknown>;
  $connect?: unknown;
}

interface EntityManagerLike {
  query(query: string, parameters?: unknown[]): Promise<unknown>;
  queryRunner?: { isTransactionActive?: boolean; isReleased?: boolean };
  connection?: unknown;
}

/**
 * The executor of an app transaction: a `sql.begin()` handle (or anything over one: a Drizzle
 * transaction on `bun-sql`, a Prisma transaction on PrismaBunSql), a Drizzle transaction on
 * `bun:sqlite`, a Prisma interactive transaction client, or a TypeORM transaction's
 * EntityManager. A pool, a database, a bare Prisma client or `dataSource.manager` is refused:
 * a write there would commit on its own, apart from the app's.
 */
export function executorFor(tx: unknown, where: string): RawExecutor {
  const sql = unwrapSql(tx);

  if (sql) {
    if (isBunTransaction(sql)) return bunExecutor(sql);

    throw new WorkflowTransactionRequiredError(where, sql === tx ? 'connection' : 'manager');
  }

  if (tx === null || (typeof tx !== 'object' && typeof tx !== 'function'))
    throw new WorkflowTransactionRequiredError(where, 'unknown');

  const client = (tx as { session?: { client?: unknown } }).session?.client;

  if (client instanceof Database) {
    if (!client.inTransaction) throw new WorkflowTransactionRequiredError(where, 'manager');

    return {
      run: async (text, params, read) => {
        const statement = client.query(text);

        if (read) return statement.all(...(params as never[])) as Array<Record<string, unknown>>;

        statement.run(...(params as never[]));

        return [];
      },
    };
  }

  const prisma = tx as Partial<PrismaLike>;

  if (
    typeof prisma.$executeRawUnsafe === 'function' &&
    typeof prisma.$queryRawUnsafe === 'function'
  ) {
    // An interactive transaction client has no $connect (Prisma omits it there).
    if (typeof prisma.$connect === 'function')
      throw new WorkflowTransactionRequiredError(where, 'manager');

    const p = prisma as PrismaLike;

    return {
      run: async (text, params, read) => {
        if (read)
          return (await p.$queryRawUnsafe(text, ...params)) as Array<Record<string, unknown>>;

        await p.$executeRawUnsafe(text, ...params);

        return [];
      },
    };
  }

  const manager = tx as Partial<EntityManagerLike>;

  if (typeof manager.query === 'function' && 'connection' in manager) {
    const runner = manager.queryRunner;

    if (!runner?.isTransactionActive || runner.isReleased)
      throw new WorkflowTransactionRequiredError(where, 'manager');

    const m = manager as EntityManagerLike;

    return {
      run: async (text, params, read) => {
        const rows = await m.query(text, params);

        return read && Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
      },
    };
  }

  throw new WorkflowTransactionRequiredError(where, 'unknown');
}
