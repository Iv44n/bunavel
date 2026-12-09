import type { WebSocketHandler } from 'bun';
import type { StandardSchemaV1 } from '@bunavel/core';

/** Server-side pings: see `GatewayOptions.heartbeat`. */
export interface HeartbeatOptions {
  /** How often each connection is pinged, in ms. */
  interval: number;
  /** How long a pong (or any message) may take after a ping before the connection is dropped, in ms. */
  timeout: number;
}

export interface GatewayOptions {
  /**
   * Ping every connection each `interval` ms (Bun's `ws.ping()`), and terminate one that
   * sends neither a pong nor a message within `timeout` ms: a dead peer (a phone that lost
   * its network) is noticed, and `handleDisconnect` runs (code 1006). Browsers and Bun's
   * WebSocket answer pings by themselves. Paused clients are skipped. Off by default (Bun
   * still pings shortly before its own 120 s idle timeout).
   */
  heartbeat?: HeartbeatOptions | false;
  /**
   * Close a connection that sent no message for this long, in ms (pongs don't count), with
   * code 4408 and reason 'Idle timeout'. Checked a few times per period, so it closes within
   * 1.25 × idleTimeout. Off by default.
   */
  idleTimeout?: number;
  /**
   * Run the app's global interceptors and filters on every message too, and its global guards
   * as `classGuards` says (they always run on the upgrade). They then get a `WsContext`.
   * Default false.
   */
  inheritAppConfig?: boolean;
  /**
   * Where the gateway's class-level guards run (and, with `inheritAppConfig`, the app's
   * global guards besides the upgrade, where those always run):
   * - `'upgrade'` (default): on the upgrade request only, with an HTTP `Context`, where a
   *   refusal is an HTTP error. Guards written for routes (rate limits, auth) work unchanged.
   * - `'messages'`: on every message only, with a `WsContext`.
   * - `'both'`: on the upgrade and on every message.
   * Method-level guards always run on their handler's messages.
   */
  classGuards?: 'upgrade' | 'messages' | 'both';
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
