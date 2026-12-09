import type { Socket } from 'bun';
import { RpcConnectionError } from '../../exceptions/client.errors';
import type { TextCodec } from '../../interfaces/codec.interface';
import type { TcpTransportOptions } from '../../interfaces/microservice-options.interface';
import type { WireOptions } from '../../interfaces/wire-options.interface';
import type { ControlPacket, WritePacket } from '../../interfaces/packet.interface';
import type {
  ClientTransport,
  OutgoingEvent,
  OutgoingRequest,
  ReplyHandler,
} from '../../interfaces/transport.interface';
import {
  CLOSE_FLUSH_TIMEOUT,
  DEFAULT_CONNECT_TIMEOUT,
  DEFAULT_MAX_BUFFER_SIZE,
  TCP_DEFAULT_HOST,
  TCP_DEFAULT_PORT,
} from '../../microservices.constants';
import { withTimeout } from '../../utils/with-timeout';
import { textCodec } from '../../wire/codec-io';
import { resolveWire, type ResolvedWire } from '../../wire/resolve-wire';
import { FrameDecoder, FrameError } from './frame-decoder';
import { SocketWriter } from './socket-writer';

interface Connection {
  socket: Socket<undefined>;
  writer: SocketWriter;
}

/**
 * The TCP transport's client, on `Bun.connect`, with `<length>#<json>` frames. Connects on first
 * use (or connect()), and again on the next request after the connection drops: requests in
 * flight when it drops fail with RpcConnectionError, since their replies can't arrive.
 */
export class TcpClientTransport implements ClientTransport {
  private conn: Connection | undefined;
  private connecting: Promise<Connection> | undefined;
  private readonly routes = new Map<string, ReplyHandler>();
  private readonly host: string;
  private readonly port: number;
  /** The wire it speaks, and the codec of its frames. */
  readonly wire: ResolvedWire;
  private readonly codec: TextCodec;

  constructor(
    private readonly options: TcpTransportOptions = {},
    wire: WireOptions<TextCodec> = {},
  ) {
    this.wire = resolveWire(wire, 'TCP');
    this.codec = textCodec(this.wire, 'TCP');
    this.host = options.host || TCP_DEFAULT_HOST;
    this.port = options.port ?? TCP_DEFAULT_PORT;
  }

  get connected(): boolean {
    return this.conn !== undefined;
  }

  /** Requests waiting for their last reply. */
  get pending(): number {
    return this.routes.size;
  }

  async connect(): Promise<void> {
    await this.connection();
  }

  send(packet: OutgoingRequest, handler: ReplyHandler): void {
    // Encoded first: a BigInt or a cycle throws JSON's TypeError now, connected or not.
    const json = this.codec.encode(packet);
    this.routes.set(packet.id, handler);
    if (this.conn) {
      this.conn.writer.writeFrame(json);
      return;
    }
    this.connection().then(
      (conn) => {
        // Not timed out or cancelled while connecting.
        if (this.routes.has(packet.id)) conn.writer.writeFrame(json);
      },
      (error: unknown) => {
        if (this.routes.delete(packet.id)) handler.fail(error as Error);
      },
    );
  }

  cancel(id: string): void {
    this.routes.delete(id);
  }

  /** A ControlPacket on the request's connection (dropped if it is gone: so is the stream). */
  control(packet: ControlPacket): void {
    // Best effort, like the rest of pacing: a codec that throws leaves the stream as it is.
    try {
      this.conn?.writer.writeFrame(this.codec.encode(packet));
    } catch {}
  }

  /** Resolves once the event is handed to the socket; rejects if the connection drops first. */
  async emit(packet: OutgoingEvent): Promise<void> {
    const json = this.codec.encode(packet);
    const conn = await this.connection();
    if (!conn.writer.writeFrame(json))
      throw new RpcConnectionError('Connection closed before the event was sent');
    try {
      await conn.writer.flushed();
    } catch (error) {
      throw new RpcConnectionError('Connection closed before the event was sent', {
        cause: error,
      });
    }
  }

  /**
   * Send what's queued (for a second at most: a server that stopped reading can't hold it),
   * fail requests in flight, and close the connection.
   */
  async close(): Promise<void> {
    const pending = this.connecting;
    this.connecting = undefined;
    const conn = this.conn ?? (await pending?.catch(() => undefined));
    if (!conn) return;
    const flushed = await withTimeout(
      conn.writer.flushed().then(
        () => true,
        () => false,
      ),
      CLOSE_FLUSH_TIMEOUT,
      false,
    );
    this.lost(conn, new RpcConnectionError('Client closed'));
    if (flushed) conn.socket.end();
    else conn.socket.terminate();
  }

  private connection(): Promise<Connection> {
    if (this.conn) return Promise.resolve(this.conn);
    return (this.connecting ??= this.open().finally(() => {
      this.connecting = undefined;
    }));
  }

  private async open(): Promise<Connection> {
    const decoder = new FrameDecoder(
      this.options.maxBufferSize ?? DEFAULT_MAX_BUFFER_SIZE,
      this.codec,
    );
    let conn: Connection | undefined;
    let dead = false;
    const tls = this.options.tls;
    const where = `${this.host}:${this.port}`;
    const connecting = Bun.connect({
      hostname: this.host,
      port: this.port,
      tls,
      socket: {
        binaryType: 'uint8array',
        data: (s, chunk) => {
          try {
            decoder.push(chunk as Uint8Array, (message) => this.onReply(message));
          } catch (error) {
            if (!(error instanceof FrameError)) throw error;
            // The server's stream can't be trusted past a bad frame.
            if (conn) this.lost(conn, new RpcConnectionError(`Bad reply: ${error.message}`));
            s.end();
          }
        },
        drain: () => conn?.writer.drain(),
        close: (_s, error) => {
          dead = true;
          if (conn) this.lost(conn, new RpcConnectionError('Connection closed', { cause: error }));
        },
        error: () => {},
      },
    });
    const timeout = this.options.connectTimeout ?? DEFAULT_CONNECT_TIMEOUT;
    let socket: Socket<undefined> | undefined;
    try {
      socket = await withTimeout(connecting, timeout, undefined);
    } catch (error) {
      throw new RpcConnectionError(`Could not connect to ${where}: ${(error as Error).message}`, {
        cause: error,
      });
    }
    if (!socket) {
      // Timed out: a connection that opens later is closed at once.
      void connecting.then(
        (late) => late.end(),
        () => {},
      );
      throw new RpcConnectionError(`Could not connect to ${where} within ${timeout}ms`);
    }
    if (dead) throw new RpcConnectionError(`Connection to ${where} closed`);
    socket.setNoDelay(true);
    const writer = new SocketWriter(socket, {
      maxSendBuffer: this.options.maxSendBuffer,
      onOverflow: (bytes) => {
        if (conn)
          this.lost(
            conn,
            new RpcConnectionError(`${bytes} bytes queued for ${where} exceed maxSendBuffer`),
          );
        socket.terminate();
      },
    });
    conn = { socket, writer };
    this.conn = conn;
    return conn;
  }

  private onReply(message: unknown): void {
    if (typeof message !== 'object' || message === null) return;
    const packet = message as WritePacket;
    const id = packet.id;
    if (typeof id !== 'string') return;
    const handler = this.routes.get(id);
    if (!handler) return;
    if (packet.isDisposed || packet.err) this.routes.delete(id);
    handler.packet(packet);
  }

  /** The connection is gone: fail every request waiting on it. */
  private lost(conn: Connection, error: Error): void {
    if (this.conn !== conn) return;
    this.conn = undefined;
    conn.writer.close();
    const handlers = [...this.routes.values()];
    this.routes.clear();
    for (const handler of handlers) handler.fail(error);
  }
}
