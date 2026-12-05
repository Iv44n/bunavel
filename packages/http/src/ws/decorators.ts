import { ownList, readMeta } from '@bunavel/core/internal';
import type { StandardSchemaV1 } from '@bunavel/core';
import type { CtxCheck } from '@bunavel/core/internal';
import type { Class } from '@bunavel/core';
import type { WsCtx } from './types';

const GATEWAY = Symbol.for('bunavel:gateway');
const MESSAGES = Symbol.for('bunavel:messages');

export interface GatewayOptions {
  /** Max message size in bytes (Bun default 16 MB). */
  maxPayloadLength?: number;
  /**
   * Which browser origins may connect. Browsers don't apply the same-origin policy to
   * WebSocket handshakes, so with cookie auth another site could open a socket as the user.
   * - `'same-host'` (default): Origin's host and port must equal the request's Host header
   *   (scheme ignored, so it works behind a proxy that terminates TLS but keeps Host)
   * - `'same-origin'`: Origin's scheme, host and port must match the request URL. Only for
   *   plain-HTTP deployments: behind a TLS-terminating or Host-rewriting proxy they never match.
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

/**
 * Validates one allowlist entry and returns its normalized `scheme://host[:port]`. Only exact
 * http(s) origins can match what a browser sends; anything else (wildcards, wss://, app schemes
 * like capacitor:// with opaque origins) needs a function policy.
 * @internal
 */
export function normalizeAllowedOrigin(entry: unknown, path: string): string {
  const url = typeof entry === 'string' && URL.canParse(entry) ? new URL(entry) : undefined;
  const exact =
    url !== undefined &&
    url.pathname === '/' &&
    !url.search &&
    !url.hash &&
    !url.username &&
    !url.password &&
    !/[*,]/.test(url.hostname);
  if (!url || !exact || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new Error(
      `@WebSocketGateway('${path}'): origin entry ${JSON.stringify(entry)} must be an exact http(s) origin like 'https://app.example.com'; ` +
        'use a function policy for wildcards or other schemes',
    );
  }
  return url.origin;
}

/** Marks a provider as a WebSocket gateway served at `path` (upgrade on GET). */
export function WebSocketGateway(path: string, options: GatewayOptions = {}) {
  const max = options.maxPayloadLength;
  if (max !== undefined && !(Number.isInteger(max) && max > 0)) {
    throw new Error(
      `@WebSocketGateway('${path}'): maxPayloadLength must be a positive integer (bytes), got ${max}`,
    );
  }
  const origin: unknown = options.origin;
  if (Array.isArray(origin)) {
    for (const entry of origin) normalizeAllowedOrigin(entry, path);
  } else if (!(
    origin === undefined ||
    origin === '*' ||
    origin === 'same-origin' ||
    origin === 'same-host' ||
    typeof origin === 'function'
  )) {
    throw new Error(
      `@WebSocketGateway('${path}'): origin must be '*', 'same-host', 'same-origin', a function, or an array of origins like 'https://app.example.com'`,
    );
  }
  return (_target: Class, ctx: ClassDecoratorContext) => {
    ctx.metadata[GATEWAY] = { path, options } satisfies GatewayDef;
  };
}

/**
 * Handles `{ "event": <event>, "data": ... }` messages. With a schema, `data` is
 * validated and `ctx.data` is typed from it; a mismatched handler won't compile.
 * A returned value is sent back to the sender as `{ event, data: <value> }`.
 */
export function SubscribeMessage<const S extends StandardSchemaV1 | undefined = undefined>(
  event: string,
  schema?: S,
) {
  return <This, C>(
    _value: (this: This, ctx: C) => unknown,
    ctx: ClassMethodDecoratorContext<This, (this: This, ctx: C) => unknown>,
  ): CtxCheck<C, WsCtx<S>> => {
    ownList<MessageDef>(ctx.metadata, MESSAGES).push({ event, key: ctx.name, schema });
    return undefined as CtxCheck<C, WsCtx<S>>;
  };
}

export function getGateway(target: Function): GatewayDef | undefined {
  return readMeta<GatewayDef>(target, GATEWAY);
}

export function getMessages(target: Function): MessageDef[] {
  return readMeta<MessageDef[]>(target, MESSAGES) ?? [];
}
