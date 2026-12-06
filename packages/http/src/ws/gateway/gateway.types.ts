import type { StandardSchemaV1 } from '@bunavel/core';
import type { WsClient } from '../client';
import type { GatewayOptions } from '../interfaces/gateway-options.interface';
import type { WsCtx } from '../interfaces/ws-ctx.interface';

export type MessageHandler = (ctx: WsCtx<StandardSchemaV1 | undefined>) => unknown;

export interface CompiledGateway {
  name: string;
  /** Enforced per gateway; Bun is configured with the largest limit of all gateways. */
  maxPayloadLength: number;
  handlers: Map<string, { fn: MessageHandler; schema: StandardSchemaV1 | undefined }>;
  /** Builds a request-scoped gateway's instance for a new connection (before onConnect). */
  prepare: ((client: WsClient) => unknown) | undefined;
  onConnect: ((client: WsClient) => unknown) | undefined;
  onDisconnect: ((client: WsClient, code: number, reason: string) => unknown) | undefined;
  onDrain: ((client: WsClient) => unknown) | undefined;
  /** Options Bun only takes for the whole server (see serverWideOptions). */
  shared: Pick<GatewayOptions, SharedOption>;
}

/** Gateway options that Bun applies to every connection of the server, not per gateway. */
export type SharedOption = 'backpressureLimit' | 'closeOnBackpressureLimit' | 'perMessageDeflate';
