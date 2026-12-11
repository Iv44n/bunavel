import type { Socket, TCPSocketListener } from 'bun';
import { TcpContext } from '../../context/tcp.context';
import type { TcpTransportOptions } from '../../interfaces/microservice-options.interface';
import type { WireOptions } from '../../interfaces/wire-options.interface';
import type { WritePacket } from '../../interfaces/packet.interface';
import type { MessageDispatcher, ServerTransport } from '../../interfaces/transport.interface';
import {
  CLOSE_FLUSH_TIMEOUT,
  DEFAULT_INCOMPLETE_MESSAGE_TIMEOUT,
  DEFAULT_MAX_BUFFER_SIZE,
  DEFAULT_MESSAGE_RECEIVE_TIMEOUT,
  DEFAULT_WRITE_STALL_TIMEOUT,
  TCP_DEFAULT_HOST,
  TCP_DEFAULT_PORT,
} from '../../microservices.constants';
import type { ServerLogger } from '../../server/microservice-server';
import { ReplyClosedError } from '../../server/reply-errors';
import { withTimeout } from '../../utils/with-timeout';
import { resolveWire, type ResolvedWire } from '../../wire/resolve-wire';
import { FrameError } from './frame-decoder';
import { FrameWatch } from './frame-watch';
import { SocketWriter } from './socket-writer';
import { ServerFraming } from './tcp-server-framing';

interface Connection {
  decoder: ServerFraming;
  /** It speaks the native wire (a StreamPeer marker: its streams are always paced). */
  readonly native: boolean;
  writer: SocketWriter;
  watch: FrameWatch;
  context: (pattern: string) => TcpContext;
  reply: (packet: WritePacket) => void | Promise<void>;
  /** Reading is paused until the peer reads what's queued for it. */
  paused: boolean;
  /** Drops the peer if it takes nothing from a backlogged queue (writeStallTimeout). */
  stall: ReturnType<typeof setTimeout> | undefined;
}

/** Stop a connection's writer and timers. */
function stop(conn: Connection | undefined): void {
  if (!conn) return;

  conn.writer.close();
  conn.watch.stop();
  clearTimeout(conn.stall);
  conn.stall = undefined;
}

/** At most one "too many connections" warning per this many ms. */
const REFUSE_WARN_INTERVAL = 10_000;

/**
 * The TCP transport's server, on `Bun.listen`. On the 'nest' wire frames are
 * `<length>#<json>`, the length counting the JSON's UTF-16 code units. On the native one each
 * connection is read in the framing its first byte names (see ServerFraming): native frames,
 * or the 'nest' wire's for its clients. A malformed frame closes that connection, nothing
 * else.
 *
 * Backpressure: once more than a high-water mark is queued for a peer, its connection stops
 * being read (and its buffered requests stop being dispatched) and streamed replies wait,
 * until the peer catches up. Past `maxSendBuffer`, or
 * taking nothing from a backlogged queue for `writeStallTimeout`, the peer is dropped.
 */
export class TcpServerTransport implements ServerTransport {
  readonly name = 'TCP';
  private listener: TCPSocketListener<Connection | undefined> | undefined;
  private readonly sockets = new Set<Socket<Connection | undefined>>();
  private lastRefuseWarning = -Infinity;
  /** The wire it speaks, and the codec of its frames. */
  readonly wire: ResolvedWire;

  constructor(
    private readonly options: TcpTransportOptions,
    private readonly logger: ServerLogger,
    wire: WireOptions = {},
  ) {
    this.wire = resolveWire(wire, 'TCP');

    if (options.tls === true)
      throw new Error(
        'TCP microservice: `tls: true` gives the server no certificate; pass Bun TLS options ({ key, cert })',
      );
  }

  /** The bound port (useful with `port: 0`). */
  get port(): number | undefined {
    return this.listener?.port;
  }

  get hostname(): string | undefined {
    return this.listener?.hostname;
  }

  /** Open connections. */
  get connections(): number {
    return this.sockets.size;
  }

  async listen(dispatcher: MessageDispatcher): Promise<void> {
    const options = this.options;
    const maxLength = options.maxBufferSize ?? DEFAULT_MAX_BUFFER_SIZE;
    const idle = options.incompleteMessageTimeout ?? DEFAULT_INCOMPLETE_MESSAGE_TIMEOUT;
    const deadline = options.messageReceiveTimeout ?? DEFAULT_MESSAGE_RECEIVE_TIMEOUT;
    const stallTimeout = options.writeStallTimeout ?? DEFAULT_WRITE_STALL_TIMEOUT;
    const sockets = this.sockets;
    const logger = this.logger;
    const tls = options.tls;

    const fail = (socket: Socket<Connection | undefined>, message: string) => {
      logger.warn(`TCP: closing a connection from ${socket.remoteAddress}: ${message}`);
      stop(socket.data);
      socket.terminate();
    };

    /** The send queue is backlogged: give the peer writeStallTimeout to catch up. */
    const watchStall = (socket: Socket<Connection | undefined>) => {
      const conn = socket.data;

      if (!conn || conn.stall || stallTimeout <= 0) return;

      const armedAt = Date.now();

      // Pushed back while the socket keeps taking bytes: only a peer that takes nothing at
      // all for writeStallTimeout is dropped, however slowly the others drain a big reply.
      const check = () => {
        conn.stall = undefined;

        if (conn.writer.isClosed) return;

        const quiet = Date.now() - Math.max(armedAt, conn.writer.lastSentAt);

        if (quiet < stallTimeout) return arm(stallTimeout - quiet);

        fail(
          socket,
          `the peer took none of the ${conn.writer.buffered} bytes queued for it for ${stallTimeout}ms (writeStallTimeout)`,
        );
      };

      const arm = (ms: number) => {
        conn.stall = setTimeout(check, ms);
        conn.stall.unref?.();
      };

      arm(stallTimeout);
    };

    /** Dispatch the frames buffered for a connection, until its writer is backlogged. */
    const pump = (socket: Socket<Connection | undefined>) => {
      const conn = socket.data;

      if (!conn || conn.writer.isClosed) return;

      let completed = false;

      try {
        conn.decoder.read((message) => {
          completed = true;

          try {
            dispatcher.dispatch(message, conn.context, conn.reply, undefined, undefined, conn);
          } catch (error) {
            // Contained to that packet, as in-process: the frames after it are still served.
            logger.error(`TCP: dispatching a message from ${socket.remoteAddress} failed`, error);
          }

          return !conn.writer.backlogged;
        });
      } catch (error) {
        if (!(error instanceof FrameError)) throw error;

        return fail(socket, error.message);
      }

      if (conn.writer.backlogged && !conn.paused) {
        conn.paused = true;
        socket.pause();
        watchStall(socket);
      }

      conn.watch.update(conn.decoder.hasBuffered, conn.paused, completed);
    };

    this.listener = Bun.listen<Connection | undefined>({
      // An empty host (an unset env var) means the default, not every interface.
      hostname: options.host || TCP_DEFAULT_HOST,
      port: options.port ?? TCP_DEFAULT_PORT,
      tls: typeof tls === 'object' ? tls : undefined,
      socket: {
        binaryType: 'uint8array',
        open: (socket) => {
          if (options.maxConnections !== undefined && sockets.size >= options.maxConnections) {
            const now = Date.now();

            if (now - this.lastRefuseWarning >= REFUSE_WARN_INTERVAL) {
              this.lastRefuseWarning = now;
              logger.warn(
                `TCP: refusing connections past maxConnections (${options.maxConnections})`,
              );
            }

            socket.data = undefined;
            socket.terminate();

            return;
          }

          sockets.add(socket);
          const writer = new SocketWriter(socket, {
            maxSendBuffer: options.maxSendBuffer,
            onOverflow: (bytes) =>
              fail(
                socket,
                `${bytes} bytes queued for a peer that isn't reading exceed maxSendBuffer`,
              ),
            onWritable: () => {
              const conn = socket.data;

              if (!conn) return;

              clearTimeout(conn.stall);
              conn.stall = undefined;

              if (!conn.paused) return;

              conn.paused = false;
              socket.resume();
              pump(socket);
            },
          });

          socket.data = {
            decoder: new ServerFraming(this.wire, maxLength, writer, (reason) => {
              logger.warn(`TCP: refused a connection from ${socket.remoteAddress}: ${reason}`);
              // The refusal goes out first; a peer that left before it was sent is gone already.
              writer.flushed().then(
                () => socket.end(),
                () => socket.terminate(),
              );
            }),
            writer,
            watch: new FrameWatch(idle, deadline, (what) => fail(socket, what)),
            context: (pattern) => new TcpContext(socket, pattern),
            paused: false,
            stall: undefined,
            get native() {
              return this.decoder.isNative;
            },
            reply: (packet) => {
              // A stream's items (all but its last packet) are joined into fewer writes.
              const more = packet.isDisposed !== true;

              if (!socket.data!.decoder.write(packet, more)) throw new ReplyClosedError();

              if (!writer.backlogged) return;

              watchStall(socket);

              return writer.writable();
            },
          };
        },
        data: (socket, chunk) => {
          const conn = socket.data;

          if (!conn || conn.writer.isClosed) return;

          conn.decoder.push(chunk as Uint8Array);

          if (!conn.paused) pump(socket);
        },
        drain: (socket) => socket.data?.writer.drain(),
        close: (socket) => {
          sockets.delete(socket);
          stop(socket.data);

          // Its streamed replies stop, even one held waiting for the peer's credit.
          if (socket.data) dispatcher.release?.(socket.data);
        },
        error: (socket, error) => {
          logger.error(`TCP: connection error from ${socket.remoteAddress}`, error);
        },
      },
    });
  }

  /** Stop accepting connections; open ones stay, so replies still reach their clients. */
  async stopAccepting(): Promise<void> {
    this.listener?.stop(false);
  }

  /** Flush what's queued (a second at most), then close every connection. */
  async close(): Promise<void> {
    const sockets = [...this.sockets];

    // A peer that stopped reading can't hold shutdown.
    await withTimeout(
      Promise.all(sockets.map((s) => s.data?.writer.flushed().catch(() => {}))),
      CLOSE_FLUSH_TIMEOUT,
      undefined,
    );

    for (const socket of sockets) {
      const writer = socket.data?.writer;
      const unsent = writer !== undefined && writer.buffered > 0;

      stop(socket.data);

      // What's still queued would only hold the FIN behind it.
      if (unsent) socket.terminate();
      else socket.end();
    }

    this.listener?.stop(true);
    this.listener = undefined;
  }
}
