import type { RequestScope } from '@bunavel/core';
import type { ServerWebSocket } from 'bun';

export type SocketData = {
  /** Index into the compiled gateway table. */
  gateway: number;
  client: WsClient | undefined;
  /** Copied from the upgrade request's ctx.state (e.g. the authenticated user). */
  state: Map<unknown, unknown>;
  url: string;
  /** A request-scoped gateway's scope: taken over from the upgrade request, ended on close. */
  scope: RequestScope | undefined;
  /** That gateway's instance for this connection. */
  instance?: object;
  /** Set for a socket upgraded with upgradeRaw(): it handles its own frames (no gateway). */
  raw?: RawSocketHandler;
};

/** A connection that speaks its own protocol over the socket (see upgradeRaw()). */
export interface RawSocketHandler {
  open(ws: ServerWebSocket<SocketData>): void;
  message(ws: ServerWebSocket<SocketData>, data: string | Buffer): void;
  close(ws: ServerWebSocket<SocketData>, code: number, reason: string): void;
  drain?(ws: ServerWebSocket<SocketData>): void;
}

let nextId = 0;

/** One wrapper per connection (allocated on open, never per message). */
export class WsClient {
  readonly id = `${process.pid.toString(36)}-${(nextId++).toString(36)}`;

  constructor(readonly socket: ServerWebSocket<SocketData>) {}

  /** Values guards placed on ctx.state during the upgrade request. */
  get state(): Map<unknown, unknown> {
    return this.socket.data.state;
  }

  get url(): string {
    return this.socket.data.url;
  }

  get remoteAddress(): string {
    return this.socket.remoteAddress;
  }

  /**
   * Sends `{ event, data }` to this client and returns Bun's send status:
   * - `> 0`: bytes sent
   * - `-1`: queued, but the client is reading slower than you send (backpressure). Stop or
   *   slow down until the gateway's `handleDrain(client)` runs.
   * - `0`: dropped, because the connection is closed or already buffers more than the
   *   gateway's `backpressureLimit`
   *
   * `compress` applies permessage-deflate when the gateway enables `perMessageDeflate` and
   * the client negotiated it.
   */
  send(event: string, data?: unknown, compress = false): number {
    return this.socket.send(JSON.stringify({ event, data }), compress);
  }

  /** Bytes queued for this client that Bun hasn't written to the socket yet. */
  get bufferedAmount(): number {
    return this.socket.getBufferedAmount();
  }

  /**
   * Stop reading this client's messages, so a fast sender sees TCP backpressure while you
   * catch up (messages already read are still delivered). Sending still works. The idle
   * timeout is suspended while paused, so a peer that vanished isn't noticed (no close,
   * no handleDisconnect) until resume().
   */
  pause(): void {
    this.socket.pause();
  }

  resume(): void {
    this.socket.resume();
  }

  get isPaused(): boolean {
    return this.socket.isPaused;
  }

  /** Join a room. Fan-out happens natively in Bun via `server.publish`. */
  join(topic: string): void {
    this.socket.subscribe(topic);
  }

  leave(topic: string): void {
    this.socket.unsubscribe(topic);
  }

  isIn(topic: string): boolean {
    return this.socket.isSubscribed(topic);
  }

  /**
   * Broadcast to a room, excluding this client. Returns Bun's status for the whole fan-out:
   * `0` if no one else is in the room or the message was dropped for at least one member,
   * `-1` if at least one member is backpressured, otherwise the bytes sent.
   */
  broadcast(topic: string, event: string, data?: unknown, compress = false): number {
    return this.socket.publish(topic, JSON.stringify({ event, data }), compress);
  }

  close(code?: number, reason?: string): void {
    this.socket.close(code, reason);
  }
}
