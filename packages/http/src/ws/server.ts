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

  /**
   * Send to everyone in a room. Returns Bun's status for the whole fan-out, so a truthy
   * result means every member got the message or has it queued:
   * - `> 0`: bytes sent
   * - `-1`: sent, but at least one member is backpressured (queued for it)
   * - `0`: nothing sent: the server isn't listening, the room is empty, or the message
   *   was dropped for at least one member (over its `backpressureLimit`).
   *   `subscriberCount(topic)` tells an empty room apart.
   *
   * Not compressed unless `compress` is true (Bun's `server.publish` defaults to compressing;
   * short JSON messages usually grow when deflated).
   */
  to(topic: string, event: string, data?: unknown, compress = false): number {
    if (!this.server) return 0;
    return this.server.publish(topic, JSON.stringify({ event, data }), compress);
  }

  subscriberCount(topic: string): number {
    return this.server?.subscriberCount(topic) ?? 0;
  }
}
