import type { HealthIndicator, IndicatorOptions } from '../interfaces/indicator.interface';
import { defineIndicator, required } from '../utils/define-indicator';
import { loadTypeOrm } from '../utils/orm-peers';

export interface TypeOrmCheckOptions extends IndicatorOptions {
  /** A named data source (`TypeOrmModule.forRoot({ name })`). Default: the default one. */
  dataSource?: string;
  /**
   * The query to run. Default `SELECT 1`, `SELECT 1 FROM DUAL` on Oracle and
   * `SELECT 1 FROM DUMMY` on SAP HANA.
   */
  query?: string;
}

/**
 * A trivial query (`SELECT 1`, or `query`) on a TypeOrmModule data source (`@bunavel/typeorm`, SQL drivers). TypeORM can't
 * cancel a query, so on timeout the ping is abandoned and the check reports down. Default
 * name: `typeorm`, or `typeorm:<dataSource>`.
 */
export function typeormCheck(options: TypeOrmCheckOptions = {}): HealthIndicator {
  const { dataSource, query } = options;
  const name = dataSource ? `typeorm:${dataSource}` : 'typeorm';

  return defineIndicator('typeormCheck()', name, options, async (ctx) => {
    const { getConnectionManagerToken } = await loadTypeOrm();
    const manager = required(
      ctx.resolve(getConnectionManagerToken(dataSource)),
      `TypeOrmModule data source "${dataSource ?? 'default'}"`,
    );

    await manager.ping(ctx.signal, query);
  });
}
