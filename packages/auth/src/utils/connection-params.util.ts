import type { AuthContext } from '../auth.types';

/**
 * A graphql-ws operation's ConnectionInit payload (`connectionParams`), read from a resolver's
 * GqlExecutionContext; undefined on any other context, and over HTTP. @internal
 */
export function connectionParams(ctx: AuthContext): Record<string, unknown> | undefined {
  const context: unknown = (ctx as { context?: unknown }).context;

  if (typeof context !== 'object' || context === null) return undefined;

  const params: unknown = (context as { connectionParams?: unknown }).connectionParams;

  return typeof params === 'object' && params !== null && !Array.isArray(params)
    ? (params as Record<string, unknown>)
    : undefined;
}
