import type { WsClient } from '../client';
import type { GatewayOptions, HeartbeatOptions } from '../interfaces/gateway-options.interface';
import type { CompiledMessage } from '../pipeline/pipeline.types';

export interface CompiledGateway {
  name: string;
  /** Its path: also its namespace's name. */
  path: string;
  /** Server-side pings (ms), or undefined. */
  heartbeat: HeartbeatOptions | undefined;
  /** Close a connection that sent no message for this long (ms), or undefined. */
  idleTimeout: number | undefined;
  /** Enforced per gateway; Bun is configured with the largest limit of all gateways. */
  maxPayloadLength: number;
  handlers: Map<string, CompiledMessage>;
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
