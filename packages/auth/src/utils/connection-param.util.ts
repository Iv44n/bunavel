import type { AuthContext } from '../auth.types';
import { connectionParams } from './connection-params.util';

/**
 * One string entry of a graphql-ws operation's connectionParams, its name's case ignored.
 * The client writes these: read them only after what the upgrade request carries. @internal
 */
export function connectionParam(ctx: AuthContext, name: string): string | undefined {
  const params = connectionParams(ctx);

  if (params === undefined) return undefined;

  const lower = name.toLowerCase();

  for (const key of Object.keys(params)) {
    const value = params[key];

    if (key.toLowerCase() === lower && typeof value === 'string') return value;
  }

  return undefined;
}
