import { RpcConnectionError } from '../../exceptions/client.errors';
import { describeError } from './kafka-dead-letter';
import { retryDelay } from './kafka-partitions';

/** Whether `error`, or an error it wraps, is the broker's protocol error `id`. */
export function hasProtocolError(error: unknown, id: string): boolean {
  const seen = new Set<unknown>();

  const visit = (e: unknown): boolean => {
    if (!e || typeof e !== 'object' || seen.has(e)) return false;

    seen.add(e);
    const x = e as { apiId?: unknown; errors?: unknown; cause?: unknown };

    if (x.apiId === id) return true;

    if (Array.isArray(x.errors) && x.errors.some(visit)) return true;

    return visit(x.cause);
  };

  return visit(error);
}

/** A JoinGroup refused because the group's members use another protocol, said plainly. */
export function explainGroupError(error: unknown, groupId: string): unknown {
  if (!hasProtocolError(error, 'INCONSISTENT_GROUP_PROTOCOL')) return error;

  return new RpcConnectionError(
    `Kafka consumer group "${groupId}" is used by members with a different group protocol (another Kafka client library). Give this server or client a group of its own (consumer.groupId).`,
    { cause: error },
  );
}

/** Rejects with `signal`'s reason once it aborts. */
export function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);

    signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export interface WaitForBrokerOptions {
  signal: AbortSignal;
  /** ms before giving up; undefined: no limit. */
  timeout: number | undefined;
  retryInitial: number;
  retryMax: number;
  warn(message: string): void;
}

/**
 * Calls `probe` (one attempt at reaching a broker) until it succeeds, warning after each
 * failure and waiting a growing backoff between attempts. Rejects when `signal` aborts, or
 * with RpcConnectionError once `timeout` has passed.
 */
export async function waitForBroker(
  probe: () => Promise<unknown>,
  options: WaitForBrokerOptions,
): Promise<void> {
  const started = Date.now();

  for (let attempt = 1; ; attempt++) {
    try {
      await abortable(probe(), options.signal);

      return;
    } catch (error) {
      if (options.signal.aborted) throw options.signal.reason;

      const elapsed = Date.now() - started;

      if (options.timeout !== undefined && elapsed >= options.timeout)
        throw new RpcConnectionError(
          `No Kafka broker answered within ${options.timeout}ms (startupTimeout): ${describeError(error)}`,
          { cause: error },
        );

      let wait = retryDelay(attempt, options.retryInitial, options.retryMax);

      if (options.timeout !== undefined) wait = Math.min(wait, options.timeout - elapsed);

      options.warn(
        `KAFKA: no broker answered (attempt ${attempt}): ${describeError(error)}; trying again in ${wait}ms`,
      );
      await sleep(wait, options.signal);
    }
  }
}

/** Waits `ms`, or rejects at once (clearing its timer) when `signal` aborts. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };

    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal.addEventListener('abort', onAbort, { once: true });
  });
}
