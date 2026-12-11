import { AsyncLocalStorage } from 'node:async_hooks';
import type { InProcessTransportOptions } from '../../interfaces/in-process-options.interface';
import type { MessageDispatcher, ServerTransport } from '../../interfaces/transport.interface';
import { DEFAULT_MAX_BUFFER_SIZE } from '../../microservices.constants';
import type { ServerLogger } from '../../server/microservice-server';
import {
  busName,
  registerListener,
  unregisterListener,
  type InProcessListener,
} from './in-process-bus';
import {
  InProcessConnection,
  type InProcessClientEnd,
  type InProcessServerEnd,
} from './in-process-connection';

type Run = <R>(fn: () => R) => R;

/**
 * The in-process transport's server: listens on a named bus in this process instead of a
 * port. Clients of the same bus connect to it directly: no sockets, nothing keeping the
 * event loop alive. Routing, the pipeline, streaming and draining are the server's, as for
 * every transport, so handlers behave as they do over TCP.
 */
export class InProcessServerTransport
  implements ServerTransport, InProcessListener, InProcessServerEnd
{
  readonly name = 'IN_PROCESS';
  /** The bus listened on. */
  readonly bus: string;
  private readonly maxLength: number;
  private dispatcher: MessageDispatcher | undefined;
  /**
   * Runs handlers in the AsyncLocalStorage context listen() was called in, as TCP's socket
   * callbacks do: never in the caller's (a Drizzle transaction, a request's store).
   */
  private run: Run = (fn) => fn();
  private readonly open = new Set<InProcessConnection>();

  constructor(
    options: InProcessTransportOptions = {},
    private readonly logger: ServerLogger = { error() {}, warn() {} },
  ) {
    this.bus = busName(options.name);
    this.maxLength = options.maxBufferSize ?? DEFAULT_MAX_BUFFER_SIZE;
  }

  /** Clients connected. */
  get connections(): number {
    return this.open.size;
  }

  async listen(dispatcher: MessageDispatcher): Promise<void> {
    registerListener(this.bus, this);
    this.run = AsyncLocalStorage.snapshot();
    this.dispatcher = dispatcher;
  }

  /** @internal A client of the bus connects. */
  accept(client: InProcessClientEnd): InProcessConnection {
    const conn = new InProcessConnection(this, client);

    this.open.add(conn);

    return conn;
  }

  /** @internal */
  receive(conn: InProcessConnection, json: string): void {
    const dispatcher = this.dispatcher;

    if (!dispatcher) return;

    if (json.length > this.maxLength) {
      // As TCP drops a connection sending an oversized frame: its requests in flight fail.
      this.logger.warn(
        `IN_PROCESS: closing a connection on bus "${this.bus}": Frame of ${json.length} characters exceeds ${this.maxLength}`,
      );
      this.open.delete(conn);
      conn.closeFromServer('Connection closed');
      dispatcher.release?.(conn);

      return;
    }

    try {
      const packet: unknown = JSON.parse(json);

      this.run(() =>
        dispatcher.dispatch(packet, conn.context, conn.reply, undefined, undefined, conn),
      );
    } catch (error) {
      // As TCP reports a throw from its socket callbacks, instead of an uncaught exception.
      try {
        this.logger.error(`IN_PROCESS: dispatching a message on bus "${this.bus}" failed`, error);
      } catch {}
    }
  }

  /** @internal */
  detach(conn: InProcessConnection): void {
    this.open.delete(conn);
    // Its streamed replies stop, even one held waiting for the client's credit.
    this.dispatcher?.release?.(conn);
  }

  /** Leave the bus: new clients can't connect. Connected ones still get replies. */
  async stopAccepting(): Promise<void> {
    unregisterListener(this.bus, this);
  }

  /** Close every connection: their requests still in flight fail with RpcConnectionError. */
  async close(): Promise<void> {
    unregisterListener(this.bus, this);
    const conns = [...this.open];

    this.open.clear();

    for (const conn of conns) {
      conn.closeFromServer('Connection closed');
      this.dispatcher?.release?.(conn);
    }
  }
}
