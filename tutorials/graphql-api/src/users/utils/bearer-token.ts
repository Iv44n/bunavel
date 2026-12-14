import type { RequestContext } from 'bunavel';
import { GqlExecutionContext } from 'bunavel/graphql';

/**
 * The bearer token of an operation. Over HTTP it is the Authorization header; over the GraphQL
 * WebSocket, browsers can't set headers, so clients send it in the connection_init payload
 * (`connectionParams: { authorization: 'Bearer ...' }`).
 */
export function bearerToken(ctx: Pick<RequestContext, 'headers'>): string | undefined {
  const params = ctx instanceof GqlExecutionContext ? ctx.context.connectionParams : undefined;
  const value =
    typeof params?.authorization === 'string'
      ? params.authorization
      : ctx.headers.get('authorization');

  return value?.startsWith('Bearer ') ? value.slice('Bearer '.length) : undefined;
}
