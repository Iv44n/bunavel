import type { ServerWebSocket } from 'bun';

export type SocketData = {
  /** Index into the compiled gateway table. */
  gateway: number;
  client: WsClient | undefined;
  /** Copied from the upgrade request's ctx.state (e.g. the authenticated user). */
  state: Map<unknown, unknown>;
  url: string;
};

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

  send(event: string, data?: unknown): void {
    this.socket.send(JSON.stringify({ event, data }));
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

  /** Broadcast to a room, excluding this client. */
  broadcast(topic: string, event: string, data?: unknown): void {
    this.socket.publish(topic, JSON.stringify({ event, data }));
  }

  close(code?: number, reason?: string): void {
    this.socket.close(code, reason);
  }
}
