import type { SQL } from 'bun';
import type { PrismaClientClass, PrismaClientLike } from '../prisma.types';

/** `PrismaModule.forRoot()` options. Unknown keys are refused. */
export interface PrismaModuleOptions {
  /** Name a second client; inject it with `getPrismaToken(name)`. Default `'default'`. */
  name?: string;
  /**
   * Your generated `PrismaClient` class, which the module builds, connects at boot and
   * disconnects on shutdown; or a client you built (`new PrismaClient(...)`, or one from
   * `$extends()`), which the module connects but leaves open unless `autoDisconnect` is set.
   */
  client: PrismaClientClass | PrismaClientLike;
  /**
   * The class's constructor options (`log`, `omit`, `transactionOptions`...), and `adapter`
   * unless `connection` or `sql` gives one. Only with a class.
   */
  options?: Record<string, unknown>;
  /**
   * A Postgres URL or Bun.sql options: the client runs on `PrismaBunSql` with a pool of its
   * own, closed when the client disconnects. Only with a class.
   */
  connection?: string | SQL.Options;
  /**
   * A `@bunavel/sql` Postgres connection to run on, through `PrismaBunSql`: `true` or
   * `'default'` for `SqlModule.forRoot()`'s, or the `name` of another. One pool for Prisma,
   * Bun.sql and the outbox; SqlModule closes it. Only with a class.
   */
  sql?: true | string;
  /** The Postgres schema `PrismaBunSql` reports to Prisma, with `connection` or `sql`. */
  schema?: string;
  /**
   * Disconnect the client on shutdown. Default: true for a class (the module built it),
   * false for a client you passed.
   */
  autoDisconnect?: boolean;
  /**
   * Run `SELECT 1` at boot, so a bad URL fails startup rather than the first query.
   * Default true.
   */
  verifyConnection?: boolean;
}
