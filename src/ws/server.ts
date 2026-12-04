import type { Server } from 'bun';

/**
 * Injectable handle on the running server for broadcasting from anywhere
 * (services, jobs, HTTP handlers): `inject(WsServer).to('room:1', 'msg', data)`.
 */
export class WsServer {
  private server: Server<unknown> | undefined;

  /** @internal set by the application on listen() */
  attach(server: Server<unknown> | undefined): void {
    this.server = server;
  }

  /** Send to everyone in a room. Returns false if the server isn't listening yet. */
  to(topic: string, event: string, data?: unknown): boolean {
    if (!this.server) return false;
    this.server.publish(topic, JSON.stringify({ event, data }));
    return true;
  }

  subscriberCount(topic: string): number {
    return this.server?.subscriberCount(topic) ?? 0;
  }
}
