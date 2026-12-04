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
}

export type GatewayDef = { path: string; options: GatewayOptions };
export type MessageDef = { event: string; key: string | symbol; schema: StandardSchemaV1 | undefined };

/** Marks a provider as a WebSocket gateway served at `path` (upgrade on GET). */
export function WebSocketGateway(path: string, options: GatewayOptions = {}) {
  const max = options.maxPayloadLength;
  if (max !== undefined && !(Number.isInteger(max) && max > 0)) {
    throw new Error(`@WebSocketGateway('${path}'): maxPayloadLength must be a positive integer (bytes), got ${max}`);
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
export function SubscribeMessage<const S extends StandardSchemaV1 | undefined = undefined>(event: string, schema?: S) {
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
