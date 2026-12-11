import { InProcessContext } from '../../context/in-process.context';
import type { WritePacket } from '../../interfaces/packet.interface';
import { DEFAULT_HIGH_WATER_MARK } from '../../microservices.constants';
import { ReplyClosedError, serializeReply } from '../../server/reply-errors';
import { charge, schedule } from './in-process-scheduler';

/** The client side of a connection. */
export interface InProcessClientEnd {
  /** A reply, as JSON. */
  onReply(json: string): void;
  /**
   * The server closed the connection. A message, not an Error: the server may come from
   * another copy of this package, and the client builds its own RpcConnectionError.
   */
  lost(conn: InProcessConnection, message: string): void;
}

/** The server side of a connection. */
export interface InProcessServerEnd {
  readonly bus: string;
  /** A request or event, as JSON. */
  receive(conn: InProcessConnection, json: string): void;
  /** The client closed the connection. */
  detach(conn: InProcessConnection): void;
}

/** Lets timers and I/O run before a streamed reply goes on (the macrotask queue). */
const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * One client's link to an in-process server: the TCP connection's counterpart, carrying
 * JSON strings instead of frames. Packets go both ways as JSON, so a handler gets a copy of
 * the caller's data, and what JSON can't hold fails as it does over TCP.
 *
 * Requests reach the server on a microtask (on a macrotask once a turn's budget is spent:
 * see schedule()), never in the caller's stack. Replies are handed over synchronously (the
 * client only resolves its pending promises). After a closed
 * connection a reply throws ReplyClosedError, which stops a streaming handler as a dropped
 * socket would.
 */
export class InProcessConnection {
  private closedBy: 'client' | 'server' | undefined;
  /** Reply characters since the event loop last ran. */
  private unyielded = 0;
  readonly context: (pattern: string) => InProcessContext;
  readonly reply: (packet: WritePacket) => void | Promise<void>;

  constructor(
    private readonly server: InProcessServerEnd,
    private readonly client: InProcessClientEnd,
  ) {
    const bus = server.bus;

    this.context = (pattern) => new InProcessContext(bus, pattern);

    this.reply = (packet) => {
      // Serialized first, as TCP does: a BigInt or a cycle throws ReplySerializationError.
      const json = serializeReply(packet);

      if (this.closedBy) throw new ReplyClosedError();

      this.client.onReply(json);
      // A stream whose source never waits on I/O would otherwise run on microtasks alone,
      // starving timers (the caller's timeout) and I/O. TCP pauses at its high-water mark;
      // this lets the event loop turn there.
      charge(json.length);
      this.unyielded += json.length;

      if (this.unyielded < DEFAULT_HIGH_WATER_MARK) return;

      this.unyielded = 0;

      return yieldToEventLoop();
    };
  }

  get closed(): boolean {
    return this.closedBy !== undefined;
  }

  /**
   * Client to server. What was sent before the client closed still arrives (as a TCP close
   * flushes first); after the server closed it is dropped. Returns a promise when the packet
   * waits for the event loop to turn (see schedule()): it resolves once it was delivered.
   */
  send(json: string): Promise<void> | undefined {
    return schedule(() => {
      if (this.closedBy !== 'server') this.server.receive(this, json);
    }, json.length);
  }

  /** The client closes: later replies throw ReplyClosedError. */
  closeFromClient(): void {
    if (this.closedBy) return;

    this.closedBy = 'client';
    this.server.detach(this);
  }

  /** The server closes: the client fails the requests in flight. */
  closeFromServer(message: string): void {
    if (this.closedBy) return;

    this.closedBy = 'server';
    this.client.lost(this, message);
  }
}
