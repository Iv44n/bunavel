import { instrumentationHere } from '@bunavel/core/internal';
import type { EmitOptions, SendOptions } from '../interfaces/client-options.interface';
import type { Pattern } from '../interfaces/packet.interface';
import type { ClientTransport } from '../interfaces/transport.interface';
import { DEFAULT_REQUEST_TIMEOUT, DEFAULT_STREAM_CREDIT } from '../microservices.constants';
import { patternToRoute } from '../utils/transform-pattern';
import { ReplyStream } from './reply-stream';
import { startRequest } from './start-request';
import { beginClientCall, endingSink } from './observe-client';
import { checkHeaders } from '../utils/check-headers';

/**
 * A client of a microservice. `send()` is request–response and
 * returns a ReplyStream (await it, or iterate a streamed reply) instead of an Observable;
 * `emit()` sends an event and resolves once the transport has it on its way: written to the
 * socket (TCP), acknowledged by the broker (NATS), or, in-process, at once or after its
 * delivery when the event loop's turn has spent its budget.
 *
 * Connects on first use, or call connect() to fail fast at startup. Closed on app shutdown.
 */
export class ClientProxy {
  private readonly timeout: number;
  /** The app's observability hooks, looked up per call (requests and events are traced). */
  protected readonly instrumentation = instrumentationHere();

  constructor(
    private readonly transport: ClientTransport,
    options: { timeout?: number } = {},
  ) {
    this.timeout = options.timeout ?? DEFAULT_REQUEST_TIMEOUT;
  }

  get connected(): boolean {
    return this.transport.connected;
  }

  connect(): Promise<void> {
    return this.transport.connect();
  }

  close(): Promise<void> {
    return this.transport.close();
  }

  /**
   * Send a request. The ReplyStream resolves to the reply, or rejects with an RpcException
   * holding what the server sent as `err`, an RpcTimeoutError when no reply arrives for
   * `timeout` ms (counted again after each value of a stream), or an RpcConnectionError.
   *
   * Iterated, a streamed reply is paced where the transport and the server support it: at
   * most `credit` items (default 1024) wait unread while the server's source is held (and
   * the timeout doesn't run while it waits for the consumer), and breaking out of the loop,
   * a timeout or an abort stops the server's source.
   */
  send<R = unknown, D = unknown>(pattern: Pattern, data: D, options?: SendOptions): ReplyStream<R> {
    const route = patternToRoute(pattern);
    const timeout = options?.timeout ?? this.timeout;
    const signal = options?.signal;
    const credit = options?.credit ?? DEFAULT_STREAM_CREDIT;
    const own = checkHeaders(options?.headers, 'send');

    return new ReplyStream<R>((sink, iterating) => {
      const observed = beginClientCall(this.instrumentation(), this.transport, route, false);

      if (!observed)
        return startRequest(this.transport, route, data, sink, iterating, {
          timeout,
          signal,
          credit,
          headers: own,
        });

      const { call, headers } = observed;

      return startRequest(this.transport, route, data, endingSink(sink, call), iterating, {
        timeout,
        signal,
        credit,
        headers: own ? { ...own, ...headers } : headers,
      });
    });
  }

  /** Send an event (no reply). Resolves once it is handed to the connection. */
  emit<D = unknown>(pattern: Pattern, data: D, options?: EmitOptions): Promise<void> {
    const route = patternToRoute(pattern);
    let own: Record<string, string> | undefined;

    try {
      own = checkHeaders(options?.headers, 'emit');
    } catch (error) {
      // emit() reports failures through its promise, as a transport's are.
      return Promise.reject(error);
    }

    const observed = beginClientCall(this.instrumentation(), this.transport, route, true);

    if (!observed)
      return this.transport.emit(
        own ? { pattern: route, data, headers: own } : { pattern: route, data },
      );

    const { call } = observed;
    const headers = own ? { ...own, ...observed.headers } : observed.headers;

    return this.transport.emit({ pattern: route, data, headers }).then(
      () => call.end(),
      (error: unknown) => {
        call.end({ error });
        throw error;
      },
    );
  }

  onApplicationShutdown(): Promise<void> {
    return this.close();
  }
}
