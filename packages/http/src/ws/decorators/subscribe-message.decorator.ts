import type { StandardSchemaV1 } from '@bunavel/core';
import { type CtxCheck, ownList, readMeta } from '@bunavel/core/internal';
import type { MessageDef } from '../interfaces/gateway-options.interface';
import type { WsCtx } from '../interfaces/ws-ctx.interface';
import { MESSAGES } from '../ws.constants';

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

export function getMessages(target: Function): MessageDef[] {
  return readMeta<MessageDef[]>(target, MESSAGES) ?? [];
}
