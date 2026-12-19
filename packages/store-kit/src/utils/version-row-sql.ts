import type { SqlDialectName } from '../store-kit.types';
import { quoteIdentifier } from './quote-identifier';

/**
 * The statement recording `version` in a versions table, as text for scripts: a no-op when the
 * row exists (`insert ignore` on MySQL, `on conflict ... do nothing` elsewhere), so re-applying
 * a script doesn't fail on it. `appliedAt` is SQL; `conflict: 'any'` leaves out the target.
 */
export function versionRowSql(
  dialect: SqlDialectName,
  table: string,
  version: number,
  appliedAt: string,
  conflict: 'version' | 'any' = 'version',
): string {
  const t = quoteIdentifier(dialect, table);

  if (dialect === 'mysql')
    return `insert ignore into ${t} (version, applied_at) values (${version}, ${appliedAt})`;

  const target = conflict === 'version' ? ' (version)' : '';

  return `insert into ${t} (version, applied_at) values (${version}, ${appliedAt}) on conflict${target} do nothing`;
}
