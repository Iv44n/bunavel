import type { Server } from 'bun';
import type { RawSocketHandler, SocketData } from './client';

/**
 * Upgrades `req` to a WebSocket whose frames go to `handler` instead of a gateway, on the
 * app's single Bun `websocket` handler (for protocols like graphql-ws). Shutdown closes it
 * with the gateways' sockets. Returns false when the request can't be upgraded (not a
 * WebSocket handshake, or `app.handle()`, which has no socket).
 *
 * Bun takes one `maxPayloadLength` for the whole server: the largest gateway's, or Bun's
 * default 16 MB without gateways. Raw sockets share it, so a handler that wants a smaller
 * limit checks each message's size itself (and closes with 1009).
 * @internal
 */
export function upgradeRaw(
  server: Server<unknown>,
  req: Request,
  handler: RawSocketHandler,
  headers?: Record<string, string>,
): boolean {
  const data: SocketData = {
    gateway: -1,
    client: undefined,
    state: new Map(),
    url: req.url,
    scope: undefined,
    raw: handler,
  };

  return server.upgrade(req, { data, headers });
}
