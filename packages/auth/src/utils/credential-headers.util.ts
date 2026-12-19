import { CREDENTIAL_HEADERS } from '../auth.constants';
import type { AuthContext } from '../auth.types';
import { connectionParams } from './connection-params.util';
import { readHeader } from './read-header.util';

/**
 * Headers to hand an auth server (Better Auth) for `ctx`: the request's own on HTTP and on a
 * gateway; elsewhere a copy with the credentials (Authorization, Cookie) that a graphql-ws
 * operation's connectionParams or a microservice message carries. @internal
 */
export function credentialHeaders(ctx: AuthContext): Headers {
  const own: unknown = (ctx as { headers?: unknown }).headers;

  if (own instanceof Headers && connectionParams(ctx) === undefined) return own;

  const headers = new Headers(own instanceof Headers ? own : undefined);

  for (const name of CREDENTIAL_HEADERS) {
    const value = readHeader(ctx, name);

    if (value !== undefined) headers.set(name, value);
  }

  return headers;
}
