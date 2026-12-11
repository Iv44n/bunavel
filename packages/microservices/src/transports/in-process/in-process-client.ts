import { RpcConnectionError } from '../../exceptions/client.errors';
import type { InProcessTransportOptions } from '../../interfaces/in-process-options.interface';
import type { ControlPacket, WritePacket } from '../../interfaces/packet.interface';
import type {
  ClientTransport,
  OutgoingEvent,
  OutgoingRequest,
  ReplyHandler,
} from '../../interfaces/transport.interface';
import { DEFAULT_MAX_BUFFER_SIZE } from '../../microservices.constants';
import { busName, findListener } from './in-process-bus';
import type { InProcessClientEnd, InProcessConnection } from './in-process-connection';

/**
 * The in-process transport's client: connects to the server listening on its bus in this
 * process. Behaves as the TCP client does: it connects on first use (or connect()), fails
 * with RpcConnectionError when nothing listens on the bus (as a refused connection does,
 * rather than waiting for a server), fails requests in flight when either side closes, and
 * connects again on the next request.
 *
 * Close clients you are done with (ClientsModule does on shutdown): an open one stays in
 * its server's connections, as an open TCP socket would.
 */
export class InProcessClientTransport implements ClientTransport, InProcessClientEnd {
  /** The bus this client connects to. */
  readonly bus: string;
  private conn: InProcessConnection | undefined;
  private readonly routes = new Map<string, ReplyHandler>();
  private readonly maxLength: number;

  constructor(options: InProcessTransportOptions = {}) {
    this.bus = busName(options.name);
    this.maxLength = options.maxBufferSize ?? DEFAULT_MAX_BUFFER_SIZE;
  }

  get connected(): boolean {
    return this.conn !== undefined;
  }

  /** Requests waiting for their last reply. */
  get pending(): number {
    return this.routes.size;
  }

  /** Rejects with RpcConnectionError when no server listens on the bus. */
  async connect(): Promise<void> {
    this.connection();
  }

  send(packet: OutgoingRequest, handler: ReplyHandler): void {
    // Serialized first, as the TCP client encodes its frame: a BigInt or a cycle throws.
    const json = JSON.stringify(packet);
    let conn: InProcessConnection;

    try {
      conn = this.connection();
    } catch (error) {
      // Asynchronously, as a refused TCP connection fails.
      queueMicrotask(() => handler.fail(error as Error));

      return;
    }

    this.routes.set(packet.id, handler);
    // Its reply comes after the delivery, so a caller awaiting it already waits for the turn.
    void conn.send(json);
  }

  cancel(id: string): void {
    this.routes.delete(id);
  }

  /** A ControlPacket on the request's connection (dropped if it is gone: so is the stream). */
  control(packet: ControlPacket): void {
    void this.conn?.send(JSON.stringify(packet));
  }

  /**
   * Resolves once the event is on its way, as TCP's emit waits for its socket: at once
   * while the event loop's turn has budget left, else when the event is delivered. A loop of
   * `await emit()` therefore lets the event loop turn instead of queueing without bound.
   */
  async emit(packet: OutgoingEvent): Promise<void> {
    // Serialized first: a BigInt or a cycle throws JSON's TypeError, a server there or not.
    const json = JSON.stringify(packet);

    await this.connection().send(json);
  }

  /** Fail requests in flight and disconnect. What was already sent is still handled. */
  async close(): Promise<void> {
    const conn = this.conn;

    if (!conn) return;

    this.conn = undefined;
    conn.closeFromClient();
    this.failAll(new RpcConnectionError('Client closed'));
  }

  /** @internal */
  onReply(json: string): void {
    if (json.length > this.maxLength) {
      // As the TCP client drops a connection sending an oversized frame.
      const conn = this.conn;

      if (!conn) return;

      this.conn = undefined;
      conn.closeFromClient();
      this.failAll(
        new RpcConnectionError(
          `Bad reply: Frame of ${json.length} characters exceeds ${this.maxLength}`,
        ),
      );

      return;
    }

    const packet = JSON.parse(json) as WritePacket;
    const id = packet.id;

    if (typeof id !== 'string') return;

    const handler = this.routes.get(id);

    if (!handler) return;

    if (packet.isDisposed || packet.err) this.routes.delete(id);

    handler.packet(packet);
  }

  /** @internal The server closed the connection. */
  lost(conn: InProcessConnection, message: string): void {
    if (this.conn !== conn) return;

    this.conn = undefined;
    this.failAll(new RpcConnectionError(message));
  }

  private connection(): InProcessConnection {
    if (this.conn) return this.conn;

    const listener = findListener(this.bus);

    if (!listener)
      throw new RpcConnectionError(
        `No in-process microservice is listening on bus "${this.bus}" (start it before sending)`,
      );

    return (this.conn = listener.accept(this));
  }

  private failAll(error: Error): void {
    const handlers = [...this.routes.values()];

    this.routes.clear();

    for (const handler of handlers) handler.fail(error);
  }
}
