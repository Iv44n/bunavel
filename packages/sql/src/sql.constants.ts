import type { SQL } from 'bun';
import { InjectionToken, type Token } from '@bunavel/core';

/**
 * Injection token AND type for the default connection: `inject(Sql)` returns
 * Bun's native SQL client (Postgres, MySQL or SQLite, chosen by the URL).
 */
export interface Sql extends SQL {}
export abstract class Sql {}

const tokens = new Map<string, InjectionToken<Sql>>();

export function tokenFor(name: string | undefined): Token<Sql> {
  if (!name) return Sql;

  let t = tokens.get(name);

  if (!t) tokens.set(name, (t = new InjectionToken<Sql>(`Sql(${name})`)));

  return t;
}
