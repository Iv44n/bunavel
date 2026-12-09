import { RpcConnectionError } from '../../exceptions/client.errors';

/** A client error as an RpcConnectionError (kept as is when it already is one). */
export const connectionError = (what: string, error: unknown) =>
  error instanceof RpcConnectionError
    ? error
    : new RpcConnectionError(`${what}: ${(error as Error)?.message ?? String(error)}`, {
        cause: error,
      });

/** Trace context and the request id as Kafka headers; a record's own headers win. */
export function withContextHeaders(
  into: Record<string, unknown>,
  headers: Record<string, string> | undefined,
): void {
  if (headers) for (const [k, v] of Object.entries(headers)) if (!(k in into)) into[k] = v;
}
