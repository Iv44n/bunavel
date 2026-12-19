import { Context } from '@bunavel/http';
import type { AuthContext } from '../auth.types';

/**
 * Whether `value` is a guard's context rather than a user: an HTTP Context, or a transport's
 * own (GqlExecutionContext, WsContext, RpcContext), which names itself with getType() and
 * carries the handler's `route` and a `state` bag. @internal
 */
export function isAuthContext(value: unknown): value is AuthContext {
  if (value instanceof Context) return true;

  if (typeof value !== 'object' || value === null) return false;

  const ctx = value as { getType?: unknown; route?: unknown };

  return typeof ctx.getType === 'function' && typeof ctx.route === 'object' && 'state' in value;
}
