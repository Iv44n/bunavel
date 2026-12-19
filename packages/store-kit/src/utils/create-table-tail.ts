import type { SqlDialectName } from '../store-kit.types';

/** What follows `create table (...)`: InnoDB and utf8mb4 on MySQL, nothing elsewhere. */
export function createTableTail(dialect: SqlDialectName): string {
  return dialect === 'mysql' ? ' engine=InnoDB default charset=utf8mb4' : '';
}
