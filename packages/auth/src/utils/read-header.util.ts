import { CREDENTIAL_HEADERS } from '../auth.constants';
import type { AuthContext } from '../auth.types';
import { connectionParam } from './connection-param.util';

/**
 * A request header, whatever the transport:
 * - an HTTP route, a resolver over HTTP: the request's header;
 * - a graphql-ws operation: the upgrade request's header. For `authorization` and `cookie`
 *   only, a `connectionParams` entry of that name (any case) fills in when the upgrade request
 *   has none. The client writes connectionParams, so they never mask a header the upgrade
 *   request carries, and never stand in for any other header (one a proxy sets or strips);
 * - a gateway's upgrade or message: the upgrade request's header;
 * - a microservice message: the message's header (`ctx.header(name)`: the transport's own,
 *   such as NATS or Kafka headers and gRPC metadata, else one a bunavel client sent).
 *
 *   const key = readHeader(ctx, 'x-api-key');
 */
export function readHeader(ctx: AuthContext, name: string): string | undefined {
  const headers: unknown = (ctx as { headers?: unknown }).headers;

  if (headers instanceof Headers) {
    const own = headers.get(name);

    if (own !== null) return own;

    return CREDENTIAL_HEADERS.includes(name.toLowerCase()) ? connectionParam(ctx, name) : undefined;
  }

  // An RpcContext: its header(name) reads the message's (an HTTP Context's header() sets one).
  const rpc = ctx as { getType?: () => unknown; header?: (name: string) => unknown };

  if (typeof rpc.getType === 'function' && rpc.getType() === 'rpc' && rpc.header) {
    const value = rpc.header(name);

    return typeof value === 'string' ? value : undefined;
  }

  return undefined;
}
