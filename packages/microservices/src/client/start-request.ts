import { RpcTimeoutError } from '../exceptions/client.errors';
import { RpcException } from '../exceptions/rpc.exception';
import type { WritePacket } from '../interfaces/packet.interface';
import type {
  ClientTransport,
  OutgoingRequest,
  ReplyHandler,
} from '../interfaces/transport.interface';
import { STREAM_CREDIT_RESEND } from '../microservices.constants';
import type { ReplySink, RequestHandle } from './reply-stream';
import { StreamPacing } from './stream-pacing';

/** What a request given up by its consumer (a `for await` left early) ends with. */
export class RequestAbandoned extends Error {
  constructor() {
    super('Request abandoned');
    this.name = 'RequestAbandoned';
  }
}

const MAX_TIMER_MS = 2 ** 31 - 1;
const hasTimer = (ms: number) => Number.isFinite(ms) && ms > 0 && ms <= MAX_TIMER_MS;
/** Most ms between two resends of a paced stream's credit while its consumer waits. */
const MAX_RESEND_DELAY = 30_000;
/**
 * ms a request given up before its first reply still listens for one: a server that paces
 * it (`flow`) is then told to stop.
 */
const LINGER = 30_000;
/** Requests listening so at most, in this process: past it, one given up is forgotten at once. */
const MAX_LINGERING = 10_000;
let lingering = 0;

/** A sink that drops everything: a settled request keeps no reference to its consumer. */
const DEAD_SINK: ReplySink<never> = { next() {}, error() {}, complete() {} };

/** What the server sent as `err`, as an Error to reject with (getError() keeps the original). */
function toError(err: unknown): RpcException {
  return new RpcException(typeof err === 'object' && err !== null ? err : String(err));
}

export interface RequestOptions {
  timeout: number;
  signal?: AbortSignal;
  /** Items a paced stream may run ahead of its consumer; 0: not paced. */
  credit: number;
  /** Trace context and the request id, sent with the request. */
  headers?: Record<string, string>;
}

/**
 * Sends one request and feeds its replies to `sink`: the timeout (counted again after each
 * value, and not while a paced server waits for the consumer), the abort signal, and, for
 * an iterated reply, the stream's pacing and cancel.
 */
export function startRequest<R>(
  transport: ClientTransport,
  route: string,
  data: unknown,
  consumer: ReplySink<R>,
  iterating: boolean,
  options: RequestOptions,
): RequestHandle {
  const { timeout, signal } = options;
  let sink: ReplySink<R> = consumer;
  const id = crypto.randomUUID();
  const pacing =
    iterating && transport.control && options.credit > 0
      ? new StreamPacing(transport, id, route, options.credit)
      : undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resendTimer: ReturnType<typeof setTimeout> | undefined;
  let lingerTimer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  /** The consumer waits for a value (none queued), since this time. */
  let waitingSince = 0;
  let lastArrival = 0;

  const stopResending = () => {
    clearTimeout(resendTimer);
    resendTimer = undefined;
  };

  // The consumer is let go once told the end (a lingering request may outlive it).
  const fail = (error: unknown) => {
    const to = sink;

    sink = DEAD_SINK;
    to.error(error);
  };

  const complete = () => {
    const to = sink;

    sink = DEAD_SINK;
    to.complete();
  };

  const settle = () => {
    settled = true;
    clearTimeout(timer);
    stopResending();
    signal?.removeEventListener('abort', onAbort);
  };

  const forget = () => {
    if (lingerTimer) {
      clearTimeout(lingerTimer);
      lingerTimer = undefined;
      lingering--;
    }

    transport.cancel(id);
  };

  const abandon = (error: unknown) => {
    if (settled) return;

    settle();

    if (pacing?.isPaced) {
      forget();
      pacing.cancel();
    } else if (pacing && lingering < MAX_LINGERING) {
      // No reply yet: keep listening a while, to stop a server that answers late.
      lingering++;
      lingerTimer = setTimeout(forget, LINGER);
      lingerTimer.unref?.();
    } else forget();

    fail(error);
  };

  const onAbort = () => abandon(signal!.reason);

  const arm = () => {
    if (!hasTimer(timeout)) return;

    clearTimeout(timer);
    timer = setTimeout(
      () => abandon(new RpcTimeoutError(route, timeout, transport.timeoutHint?.(id))),
      timeout,
    );
  };

  const disarm = () => {
    clearTimeout(timer);
    timer = undefined;
  };

  // One timer while the consumer waits, not one per wait: it checks when it fires.
  const resendLater = (delay: number) => {
    resendTimer = setTimeout(() => {
      resendTimer = undefined;

      if (settled || waitingSince === 0) return;

      const quiet = Date.now() - Math.max(lastArrival, waitingSince);

      if (quiet < delay) return resendLater(delay - quiet);

      pacing!.resend();
      resendLater(Math.min(delay * 2, MAX_RESEND_DELAY));
    }, delay);
  };

  if (signal?.aborted) {
    fail(signal.reason);

    return { abandon: () => {} };
  }

  signal?.addEventListener('abort', onAbort, { once: true });
  arm();
  const handler: ReplyHandler = {
    packet: (packet: WritePacket) => {
      if (settled) {
        if (!lingerTimer) return;

        // A late reply to a request given up: stop a pacing server, then forget it.
        if (packet.flow === true || typeof packet.flow === 'string') {
          pacing!.arrived(packet);
          pacing!.cancel();
          forget();
        } else if (packet.isDisposed || packet.err) forget();

        return;
      }

      if (resendTimer) lastArrival = Date.now();

      // A falsy err (null, 0, "") is no error.
      if (packet.err) {
        settle();

        return fail(toError(packet.err));
      }

      if (packet.isDisposed) {
        pacing?.arrived(packet);
        settle();

        if (packet.response !== undefined) sink.next(packet.response as R);

        return complete();
      }

      // Held by the consumer, not the server: no timeout until it reads on.
      if (pacing?.arrived(packet)) disarm();
      else arm();

      sink.next(packet.response as R);
    },
    fail: (error: Error) => {
      if (settled) return forget();

      settle();
      fail(error);
    },
  };

  try {
    const request: OutgoingRequest = { pattern: route, data, id };

    if (pacing) request.credit = options.credit;

    if (options.headers) request.headers = options.headers;

    transport.send(request, handler, hasTimer(timeout) ? { timeout } : {});
  } catch (error) {
    // Data JSON can't hold (a BigInt, a cycle): reject now, and clear the timer.
    settle();
    forget();
    fail(error);
  }

  return {
    abandon: () => abandon(new RequestAbandoned()),
    pulled: () => {
      waitingSince = 0;

      if (!settled && pacing?.pulled()) arm();
    },
    waiting: () => {
      if (settled || !pacing?.isPaced) return;

      // The consumer waits: the timeout runs, and a credit that may have been lost is sent
      // again if nothing comes.
      waitingSince = Date.now();

      if (!timer) arm();

      if (!resendTimer) resendLater(STREAM_CREDIT_RESEND);
    },
  };
}
