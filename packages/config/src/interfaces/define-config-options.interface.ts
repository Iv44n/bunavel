import type { Env } from '../config.types';

export interface DefineConfigOptions {
  /** Prefix for error paths (`db.url: ...`). */
  namespace?: string;
  /** Map raw env vars onto the schema's input shape. Default: the whole env. */
  select?: (env: Env) => unknown;
}
