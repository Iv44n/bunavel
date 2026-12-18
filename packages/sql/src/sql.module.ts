import { Module, type DynamicModule } from '@bunavel/core';
import type { Token } from '@bunavel/core';
import { instrumentationHere } from '@bunavel/core/internal';
import type { SqlAsyncOptions } from './interfaces/sql-async-options.interface';
import type { SqlOptions } from './interfaces/sql-options.interface';
import { tokenFor, type Sql } from './sql.constants';
import { connect } from './sql.providers';
import { managerTokenFor, SqlConnectionManager } from './sql-connection-manager';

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
        useFactory: async (...deps: unknown[]) => {
          // Read before the factory's first await loses the app being built.
          const source = instrumentationHere();

          return connect({ name: options.name, ...(await factory(...deps)) }, source);
        },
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
