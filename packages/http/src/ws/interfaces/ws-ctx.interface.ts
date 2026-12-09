import type { StandardSchemaV1 } from '@bunavel/core';
import type { WsContext } from '../context/ws-context';

/** A `@SubscribeMessage` handler's context, with `data` typed from the handler's schema. */
export type WsCtx<S extends StandardSchemaV1 | undefined = undefined> = WsContext<
  S extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<S> : unknown
>;
