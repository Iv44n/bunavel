import type { SQL } from 'bun';

export type SqlOptions = SQL.Options & {
  /** Name a second connection; inject it with `inject(SqlModule.token('name'))`. */
  name?: string;
  /** Run `select 1` at boot so a bad URL fails startup, not the first request. Default true. */
  verifyConnection?: boolean;
  /** Seconds to wait for in-flight queries on shutdown. Default 5. */
  closeTimeout?: number;
};
