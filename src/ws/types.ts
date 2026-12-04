import type { StandardSchemaV1 } from '../core/standard-schema';
import type { WsClient } from './client';
import type { WsServer } from './server';

export type WsCtx<S extends StandardSchemaV1 | undefined = undefined> = {
  readonly client: WsClient;
  readonly event: string;
  readonly data: S extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<S> : unknown;
  readonly server: WsServer;
};

export interface OnGatewayConnection {
  /** Runs after the upgrade. Guards have already run; their `ctx.state` is on `client.state`. */
  handleConnection(client: WsClient): unknown;
}

export interface OnGatewayDisconnect {
  handleDisconnect(client: WsClient, code: number, reason: string): unknown;
}
