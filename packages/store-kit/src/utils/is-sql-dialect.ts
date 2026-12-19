import { SQL_DIALECTS } from '../store-kit.constants';
import type { SqlDialectName } from '../store-kit.types';

/** Whether `name` is a dialect the stores support (the `dialect` argument of the DDL helpers). */
export function isSqlDialect(name: unknown): name is SqlDialectName {
  return SQL_DIALECTS.includes(name as SqlDialectName);
}
