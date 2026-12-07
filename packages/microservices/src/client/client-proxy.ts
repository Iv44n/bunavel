import { RpcTimeoutError } from '../exceptions/client.errors';
import { RpcException } from '../exceptions/rpc.exception';
import type { SendOptions } from '../interfaces/client-options.interface';
import type { Pattern, WritePacket } from '../interfaces/packet.interface';
import type { ClientTransport } from '../interfaces/transport.interface';
import { DEFAULT_REQUEST_TIMEOUT } from '../microservices.constants';
import { patternToRoute } from '../utils/transform-pattern';
import { ReplyStream } from './reply-stream';

const MAX_TIMER_MS = 2 ** 31 - 1;
const hasTimer = (ms: number) => Number.isFinite(ms) && ms > 0 && ms <= MAX_TIMER_MS;

/** What the server sent as `err`, as an Error to reject with (getError() keeps the original). */
function toError(err: unknown): RpcException {
  return new RpcException(typeof err === 'object' && err !== null ? err : String(err));
}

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
   */
  send<R = unknown, D = unknown>(pattern: Pattern, data: D, options?: SendOptions): ReplyStream<R> {
    const route = patternToRoute(pattern);
    const timeout = options?.timeout ?? this.timeout;
    const signal = options?.signal;
    return new ReplyStream<R>((sink) => {
      const id = crypto.randomUUID();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let settled = false;
      const settle = () => {
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      const abandon = (error: unknown) => {
        if (settled) return;
        settle();
        this.transport.cancel(id);
        sink.error(error);
      };
      const onAbort = () => abandon(signal!.reason);
      const arm = () => {
        if (!hasTimer(timeout)) return;
        clearTimeout(timer);
        timer = setTimeout(() => abandon(new RpcTimeoutError(route, timeout)), timeout);
      };
      if (signal?.aborted) {
        sink.error(signal.reason);
        return () => {};
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      arm();
      const handler = {
        packet: (packet: WritePacket) => {
          if (settled) return;
          // Like Nest, a falsy err (null, 0, "") is no error.
          if (packet.err) {
            settle();
            return sink.error(toError(packet.err));
          }
          if (packet.isDisposed) {
            settle();
            if (packet.response !== undefined) sink.next(packet.response as R);
            return sink.complete();
          }
          arm();
          sink.next(packet.response as R);
        },
        fail: (error: Error) => {
          if (settled) return;
          settle();
          sink.error(error);
        },
      };
      try {
        this.transport.send({ pattern: route, data, id }, handler);
      } catch (error) {
        // Data JSON can't hold (a BigInt, a cycle): reject now, and clear the timer.
        abandon(error);
      }
      return () => abandon(new Error('Request abandoned'));
    });
  }

  /** Send an event (no reply). Resolves once it is handed to the connection. */
  emit<D = unknown>(pattern: Pattern, data: D): Promise<void> {
    return this.transport.emit({ pattern: patternToRoute(pattern), data });
  }

  onApplicationShutdown(): Promise<void> {
    return this.close();
  }
}
