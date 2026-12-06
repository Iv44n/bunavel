import type { WsClient } from '../client';

export interface OnGatewayConnection {
  /** Runs after the upgrade. Guards have already run; their `ctx.state` is on `client.state`. */
  handleConnection(client: WsClient): unknown;
}

export interface OnGatewayDisconnect {
  handleDisconnect(client: WsClient, code: number, reason: string): unknown;
}

export interface OnGatewayDrain {
  /**
   * Runs when a client that was backpressured (a send returned `-1`) has had its queued
   * messages written, so it's a good time to send more. Not a Nest hook: Bun-specific.
   */
  handleDrain(client: WsClient): unknown;
}
