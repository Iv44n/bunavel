import type { SqlDialectName } from '../store-kit.types';

/**
 * `name` quoted for DDL in the dialect's style, each dotted part on its own: `"schema"."table"`,
 * or backticks on MySQL. Check names first: quoting doesn't escape the quote character.
 */
export function quoteIdentifier(dialect: SqlDialectName, name: string): string {
  const q = dialect === 'mysql' ? '`' : '"';

  return name
    .split('.')
    .map((part) => `${q}${part}${q}`)
    .join('.');
}
