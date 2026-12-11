import type { WsServer } from './server';
import { frame } from './wire';

/** `to(room)`'s result: emits to the room. */
export interface WsBroadcast {
  /**
   * Sends `{ event, data }` to every member, and returns Bun's status for this instance's
   * fan-out (see `WsServer.to()`). With a WebSocket adapter, other instances' members get it too.
   */
  emit(event: string, data?: unknown, compress?: boolean): number;
}

/**
 * One gateway's clients and rooms, named by its path. Gateways on different paths have
 * separate rooms: `client.join('lobby')` on `/chat` and on `/game` are two rooms.
 *
 *   inject(WsServer).of('/chat').to('lobby').emit('notice', { text: 'hi' });
 */
export class WsNamespace {
  private resolved: string | undefined;

  constructor(
    private readonly name: string,
    private readonly host: WsServer,
    /** Made before routes compiled: the served path is looked up on first use. */
    lazy = false,
  ) {
    if (!lazy) this.resolved = name;
  }

  /** The gateway's served path (with the global prefix), also the Bun topic of its clients. */
  get path(): string {
    if (this.resolved !== undefined) return this.resolved;

    const served = this.host._resolve(this.name);

    if (served !== undefined) this.resolved = served;

    return served ?? this.name;
  }

  /** @internal The Bun topic of a room of this namespace. */
  topic(room: string): string {
    return `${this.path}#${room}`;
  }

  /**
   * Sends to everyone in a room of this gateway. `to(room).emit(event, data)` and
   * `to(room, event, data)` are the same; both return Bun's status (see `WsServer.to()`).
   */
  to(room: string): WsBroadcast;
  to(room: string, event: string, data?: unknown, compress?: boolean): number;
  to(room: string, event?: string, data?: unknown, compress = false): WsBroadcast | number {
    const topic = this.topic(room);

    if (event === undefined)
      return { emit: (e, d, c = false) => this.host._publish(topic, frame(e, d, undefined), c) };

    return this.host._publish(topic, frame(event, data, undefined), compress);
  }

  /** Sends to every client connected to this gateway. */
  emit(event: string, data?: unknown, compress = false): number {
    return this.host._publish(this.path, frame(event, data, undefined), compress);
  }

  /** Members of a room of this gateway, on this instance. */
  subscriberCount(room: string): number {
    return this.host._subscribers(this.topic(room));
  }

  /** Clients connected to this gateway, on this instance. */
  get size(): number {
    return this.host._subscribers(this.path);
  }

  /** @internal Sends a locally published message to the other instances. */
  relay(topic: string, payload: string, compress: boolean): void {
    this.host._relay(topic, payload, compress);
  }
}
