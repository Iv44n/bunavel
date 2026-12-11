import type { Server } from 'bun';
import { joinPath } from '../utils/join-path';
import type { WsAdapter } from './interfaces/ws-adapter.interface';
import { type WsBroadcast, WsNamespace } from './namespace';
import { frame } from './wire';

/**
 * Injectable handle on the running server for broadcasting from anywhere
 * (services, jobs, HTTP handlers): `inject(WsServer).to('room:1').emit('msg', data)`.
 * Rooms belong to a gateway (see `of(path)`); `to()` and `emit()` here reach every gateway.
 */
export class WsServer {
  private server: Server<unknown> | undefined;
  private readonly namespaces = new Map<string, WsNamespace>();
  /** The gateways' paths, while listening. */
  private paths: readonly string[] = [];
  private adapter: WsAdapter | undefined;
  private relaying = false;
  /** Every gateway's served path, once routes have compiled. */
  private served: ReadonlySet<string> | undefined;
  /** A gateway's path as written (without the global prefix) → its served path. */
  private readonly aliases = new Map<string, string>();

  /** @internal Set when routes compile: each gateway's served path and its path as written. */
  setGateways(gateways: ReadonlyArray<{ path: string; written: string }>): void {
    this.served = new Set(gateways.map((g) => g.path));
    this.aliases.clear();
    this.namespaces.clear();

    for (const g of gateways) if (!this.served.has(g.written)) this.aliases.set(g.written, g.path);
  }

  /**
   * @internal The served path a name stands for: itself, or the gateway written as it.
   * undefined before routes compile; throws for a name no gateway answers to after.
   */
  _resolve(name: string, asked = name): string | undefined {
    if (!this.served) return undefined;

    if (this.served.has(name)) return name;

    const alias = this.aliases.get(name);

    if (alias) return alias;

    throw new Error(
      `WsServer.of('${asked}'): no gateway serves ${name} (gateways: ${[...this.served].join(', ') || 'none'})`,
    );
  }

  /** @internal set by the application on listen() */
  attach(server: Server<unknown> | undefined, paths: readonly string[] = []): void {
    this.server = server;
    this.paths = server ? paths : [];
  }

  /**
   * @internal Sets the adapter that carries broadcasts to other instances (see
   * `app.useWebSocketAdapter()`). Before listen().
   */
  useAdapter(adapter: WsAdapter): void {
    if (this.relaying || this.server)
      throw new Error('useWebSocketAdapter() must be called before listen()');

    this.adapter = adapter;
  }

  /** @internal Starts the adapter, before the server accepts connections. */
  async openAdapter(): Promise<void> {
    const adapter = this.adapter;

    if (!adapter || this.relaying) return;

    await adapter.open((topic, payload, compress) => {
      this.server?.publish(topic, payload, compress);
    });
    this.relaying = true;
  }

  /** @internal Stops the adapter, on close. */
  async closeAdapter(): Promise<void> {
    if (!this.relaying) return;

    this.relaying = false;
    await this.adapter!.close();
  }

  /**
   * One gateway's clients and rooms, by its path (`'/chat'`; `'chat'` and `'/chat/'` name it
   * too). With a global prefix, the path as written on the gateway (`'/live'`) and the served
   * one (`'/api/live'`) both work. Before routes compile the namespace resolves its path on
   * first use; after, a path no gateway serves throws.
   */
  of(path: string): WsNamespace {
    const normal = joinPath(path);
    const known = this.namespaces.get(normal);

    if (known) return known;

    const served = this._resolve(normal, path);

    if (served === undefined) return new WsNamespace(normal, this, true);

    const ns = this.namespaces.get(served) ?? new WsNamespace(served, this);

    // Only the gateways' own namespaces are kept: an unknown path would stay cached forever.
    this.namespaces.set(normal, ns);
    this.namespaces.set(served, ns);

    return ns;
  }

  /**
   * Send to everyone in a room, on every gateway. `to(room).emit(event, data)` and
   * `to(room, event, data)` are the same. Returns Bun's status for this instance's fan-out,
   * so a truthy result means every local member got the message or has it queued:
   * - `> 0`: bytes sent
   * - `-1`: sent, but at least one member is backpressured (queued for it)
   * - `0`: nothing sent: the server isn't listening, the room is empty, or the message
   *   was dropped for at least one member (over its `backpressureLimit`).
   *   `subscriberCount(room)` tells an empty room apart.
   *
   * With a WebSocket adapter, members on other instances get it too (not counted here).
   * Not compressed unless `compress` is true (Bun's `server.publish` defaults to compressing;
   * short JSON messages usually grow when deflated).
   */
  to(room: string): WsBroadcast;
  to(room: string, event: string, data?: unknown, compress?: boolean): number;
  to(room: string, event?: string, data?: unknown, compress = false): WsBroadcast | number {
    if (event === undefined) return { emit: (e, d, c = false) => this.toAll(room, e, d, c) };

    return this.toAll(room, event, data, compress);
  }

  /** Sends to every client of every gateway. Returns Bun's status, as `to()` does. */
  emit(event: string, data?: unknown, compress = false): number {
    return this.each((path) => path, frame(event, data, undefined), compress);
  }

  /** Members of a room, on every gateway, on this instance. */
  subscriberCount(room: string): number {
    let n = 0;

    for (const path of this.paths) n += this.of(path).subscriberCount(room);

    return n;
  }

  private toAll(room: string, event: string, data: unknown, compress: boolean): number {
    const payload = frame(event, data, undefined);

    if (this.paths.length === 1)
      return this._publish(`${this.paths[0]}#${room}`, payload, compress);

    return this.each((path) => `${path}#${room}`, payload, compress);
  }

  /** Bun's status over several publishes: 0 if any dropped, -1 if any queued, else bytes. */
  private each(topicOf: (path: string) => string, payload: string, compress: boolean): number {
    let out = 0;
    let dropped = false;
    let queued = false;

    for (const path of this.paths) {
      const topic = topicOf(path);
      const status = this._publish(topic, payload, compress);

      if (status === -1) queued = true;
      // 0 from an empty namespace isn't a drop.
      else if (status === 0) dropped ||= this._subscribers(topic) > 0;
      else out = status;
    }

    return dropped ? 0 : queued ? -1 : out;
  }

  /** @internal Publishes on this instance, and through the adapter to the others. */
  _publish(topic: string, payload: string, compress: boolean): number {
    if (!this.server) return 0;

    if (this.relaying) this.adapter!.publish(topic, payload, compress);

    return this.server.publish(topic, payload, compress);
  }

  /** @internal Sends a message published locally (a client's broadcast) to the other instances. */
  _relay(topic: string, payload: string, compress: boolean): void {
    if (this.relaying) this.adapter!.publish(topic, payload, compress);
  }

  /** @internal */
  _subscribers(topic: string): number {
    return this.server?.subscriberCount(topic) ?? 0;
  }
}
