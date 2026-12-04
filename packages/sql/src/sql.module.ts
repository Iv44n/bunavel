import { SQL } from 'bun';
import { Module, type DynamicModule, type ModuleImport } from '@bunavel/core';
import { InjectionToken, type Token } from '@bunavel/core';

/**
 * Injection token AND type for the default connection: `inject(Sql)` returns
 * Bun's native SQL client (Postgres, MySQL or SQLite, chosen by the URL).
 */
export interface Sql extends SQL {}
export abstract class Sql {}

export type SqlOptions = SQL.Options & {
  /** Name a second connection; inject it with `inject(SqlModule.token('name'))`. */
  name?: string;
  /** Run `select 1` at boot so a bad URL fails startup, not the first request. Default true. */
  verifyConnection?: boolean;
  /** Seconds to wait for in-flight queries on shutdown. Default 5. */
  closeTimeout?: number;
};

export interface SqlAsyncOptions {
  name?: string;
  /** Modules whose exports the factory needs (Nest's forRootAsync convention). */
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (...deps: never[]) => SqlOptions | Promise<SqlOptions>;
}

const tokens = new Map<string, InjectionToken<Sql>>();

function tokenFor(name: string | undefined): Token<Sql> {
  if (!name) return Sql;
  let t = tokens.get(name);
  if (!t) tokens.set(name, (t = new InjectionToken<Sql>(`Sql(${name})`)));
  return t;
}

// The resolved shutdown timeout per client. forRootAsync only knows it after its
// factory runs, so the manager reads it from here instead of from build().
const closeTimeouts = new WeakMap<Sql, number>();

async function connect(options: SqlOptions): Promise<Sql> {
  const { name: _name, verifyConnection = true, closeTimeout = 5, ...sqlOptions } = options;
  const sql = new SQL(sqlOptions as SQL.Options) as Sql;
  closeTimeouts.set(sql, closeTimeout);
  if (verifyConnection) {
    try {
      await sql`select 1`;
    } catch (error) {
      await sql.close().catch(() => {});
      throw new Error(
        `SqlModule: could not connect${options.name ? ` (${options.name})` : ''}: ${(error as Error).message}`,
        { cause: error },
      );
    }
  }
  return sql;
}

/** Closes the pool on shutdown and exposes a health check. One per connection. */
export class SqlConnectionManager {
  /** Seconds to wait for in-flight queries on shutdown. */
  readonly closeTimeout: number;

  constructor(
    readonly name: string,
    private readonly sql: Sql,
  ) {
    this.closeTimeout = closeTimeouts.get(sql) ?? 5;
  }

  async check(): Promise<{
    name: string;
    status: 'up' | 'down';
    latencyMs?: number;
    error?: string;
  }> {
    const start = performance.now();
    try {
      await this.sql`select 1`;
      return { name: this.name, status: 'up', latencyMs: +(performance.now() - start).toFixed(2) };
    } catch (error) {
      return { name: this.name, status: 'down', error: (error as Error).message };
    }
  }

  async onApplicationShutdown() {
    await this.sql.close({ timeout: this.closeTimeout });
  }
}

const managerTokens = new Map<string, InjectionToken<SqlConnectionManager>>();
function managerTokenFor(name: string | undefined): InjectionToken<SqlConnectionManager> {
  const key = name ?? 'default';
  let t = managerTokens.get(key);
  if (!t)
    managerTokens.set(
      key,
      (t = new InjectionToken<SqlConnectionManager>(`SqlConnectionManager(${key})`)),
    );
  return t;
}

@Module({})
export class SqlModule {
  /** Token for a named connection registered with `forRoot({ name })`. */
  static token(name?: string): Token<Sql> {
    return tokenFor(name);
  }

  /** Health/lifecycle manager for a connection: `inject(SqlModule.manager())`. */
  static manager(name?: string): Token<SqlConnectionManager> {
    return managerTokenFor(name);
  }

  static forRoot(options: SqlOptions | string): DynamicModule {
    const opts: SqlOptions = typeof options === 'string' ? { url: options } : options;
    return SqlModule.build(opts.name, { useFactory: () => connect(opts) });
  }

  static forRootAsync(options: SqlAsyncOptions): DynamicModule {
    const factory = options.useFactory as (...deps: unknown[]) => SqlOptions | Promise<SqlOptions>;
    return {
      ...SqlModule.build(options.name, {
        inject: options.inject,
        useFactory: async (...deps: unknown[]) =>
          connect({ name: options.name, ...(await factory(...deps)) }),
      }),
      imports: options.imports,
    };
  }

  private static build(
    name: string | undefined,
    factory: { useFactory: (...deps: never[]) => Promise<Sql>; inject?: Token[] },
  ): DynamicModule {
    const token = tokenFor(name);
    const managerToken = managerTokenFor(name);
    return {
      module: SqlModule,
      global: true,
      providers: [
        { provide: token, ...factory },
        {
          provide: managerToken,
          useFactory: (sql: Sql) => new SqlConnectionManager(name ?? 'default', sql),
          inject: [token],
        },
      ],
      exports: [token, managerToken],
    };
  }
}
