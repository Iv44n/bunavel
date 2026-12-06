import type { StandardSchemaV1 } from '@bunavel/core';
import type { WsClient } from '../client';
import type { WsServer } from '../server';

export type WsCtx<S extends StandardSchemaV1 | undefined = undefined> = {
  readonly client: WsClient;
  readonly event: string;
  readonly data: S extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<S> : unknown;
  readonly server: WsServer;
};
