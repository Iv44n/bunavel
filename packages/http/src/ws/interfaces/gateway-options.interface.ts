import type { WebSocketHandler } from 'bun';
import type { StandardSchemaV1 } from '@bunavel/core';

export interface GatewayOptions {
  /** Max message size in bytes (Bun default 16 MB). */
  maxPayloadLength?: number;
  /**
   * Bytes Bun may buffer for one slow connection before `send()` drops messages and returns
   * `0` (Bun default 16 MB; `0` means no limit). Bun applies it to the whole server, so
   * gateways that set it must agree.
   */
  backpressureLimit?: number;
  /**
   * Close a connection (code 1006) once it reaches `backpressureLimit`, instead of dropping
   * messages to it (Bun default false). Server-wide, like `backpressureLimit`.
   */
  closeOnBackpressureLimit?: boolean;
  /**
   * Enable permessage-deflate for clients that negotiate it (Bun default false). A message
   * is only compressed when its send asks: `client.send(event, data, true)`. Server-wide.
   */
  perMessageDeflate?: WebSocketHandler<unknown>['perMessageDeflate'];
  /**
   * Which browser origins may connect. Browsers don't apply the same-origin policy to
   * WebSocket handshakes, so with cookie auth another site could open a socket as the user.
   * - `'same-host'` (default): Origin's host and port must equal the request's Host header
   *   (scheme ignored, so it works behind a proxy that terminates TLS but keeps Host)
   * - `'same-origin'`: Origin's scheme, host and port must match the request URL. Only when
   *   the scheme reaches bunavel unchanged (plain HTTP, or `listen({ tls })`): behind a
   *   TLS-terminating or Host-rewriting proxy they never match.
   * - a list of origins, e.g. `['https://app.example.com']` (case and default ports normalized)
   * - a function `(origin, req) => boolean`; only `true` allows
   * - `'*'`: any origin
   * Requests without an Origin header (non-browser clients) are always allowed.
   */
  origin?:
    | '*'
    | 'same-host'
    | 'same-origin'
    | readonly string[]
    | ((origin: string, req: Request) => boolean);
}

export type GatewayDef = { path: string; options: GatewayOptions };
export type MessageDef = {
  event: string;
  key: string | symbol;
  schema: StandardSchemaV1 | undefined;
};
