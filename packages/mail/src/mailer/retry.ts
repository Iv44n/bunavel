import { MailTransportError } from '../errors/mail-transport.error';
import { MailValidationError } from '../errors/mail-validation.error';
import type { InternalSendOptions, SendOptions } from '../interfaces/send-options.interface';
import type { MailTransport, TransportContext } from '../interfaces/transport.interface';
import { checkMs } from '../utils/check-ms';
import { sleep } from '../utils/sleep';
import type { Resolved } from './resolve-mailer-options';

/**
 * Bun's fetch error codes for failures before the request reached the server. Not ETIMEDOUT,
 * ECONNRESET, ENETUNREACH or EHOSTUNREACH: those can come after the request went out (a route
 * lost mid-request), so delivery is unknown. Every failure is retried either way.
 */
const NOT_CONNECTED = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ConnectionRefused',
  'FailedToOpenSocket',
  'UnableToConnect',
]);

/**
 * Calls a transport until it succeeds or its retries run out. Failures are appended to
 * `failures`; undefined means it gave up. A caller abort rejects with the signal's reason.
 */
export async function attempts<T>(
  config: Resolved,
  t: MailTransport,
  call: (ctx: TransportContext) => Promise<T>,
  idempotencyKey: string,
  options: InternalSendOptions,
  failures: MailTransportError[],
): Promise<{ value: T } | undefined> {
  const { retries, minDelay, maxDelay, maxRetryAfter } = config.retries;
  const timeout = options.timeout ?? config.timeout;

  if (options.timeout !== undefined) checkMs('send(): timeout', timeout);

  for (let attempt = 1; ; attempt++) {
    options.signal?.throwIfAborted();

    try {
      if (options.track) options.track.current = t;

      const value = await once(t, call, { idempotencyKey, attempt }, timeout, options);

      if (options.track) options.track.current = undefined;

      return { value };
    } catch (error) {
      if (options.track && !options.signal?.aborted) options.track.current = undefined;

      if (options.signal?.aborted) throw options.signal.reason;

      if (error instanceof MailValidationError) throw error;

      const failure = error as MailTransportError;

      failures.push(failure);

      if (options.track && failure.delivery === 'unknown') options.track.unknown ??= t;

      if (!failure.retryable || attempt > retries) return undefined;

      // It may have gone out, and this provider can't deduplicate: a retry could send it twice.
      if (failure.delivery === 'unknown' && !t.idempotent && !config.retryUnknown) return undefined;

      let wait: number;

      if (failure.retryAfter !== undefined) {
        if (failure.retryAfter > maxRetryAfter) return undefined;

        wait = failure.retryAfter;
      } else {
        const base = Math.min(maxDelay, minDelay * 2 ** (attempt - 1));

        wait = base / 2 + Math.random() * (base / 2);
      }

      await sleep(wait, options.signal);
    }
  }
}

/** One attempt, bounded by `timeout`; any failure comes out as a MailTransportError. */
export async function once<T>(
  t: MailTransport,
  call: (ctx: TransportContext) => Promise<T>,
  ctx: { idempotencyKey: string; attempt: number },
  timeout: number,
  options: SendOptions,
): Promise<T> {
  const timer = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, timer.signal]) : timer.signal;
  let handle: ReturnType<typeof setTimeout> | undefined;
  // Raced as well as passed down, so a transport that ignores the signal still times out.
  const deadline = new Promise<never>((_, reject) => {
    const onAbort = () => reject(signal.reason);

    signal.addEventListener('abort', onAbort, { once: true });

    if (timeout > 0 && Number.isFinite(timeout))
      handle = setTimeout(
        () => timer.abort(new DOMException(`timed out after ${timeout} ms`, 'TimeoutError')),
        timeout,
      );
  });

  deadline.catch(() => {});

  try {
    return await Promise.race([call({ ...ctx, signal }), deadline]);
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;

    if (error instanceof MailTransportError || error instanceof MailValidationError) throw error;

    if (timer.signal.aborted)
      throw new MailTransportError(t.name, `timed out after ${timeout} ms`, {
        code: 'timeout',
        retryable: true,
        delivery: 'unknown',
        cause: error,
      });

    const code = (error as { code?: unknown } | null)?.code;
    const notConnected = typeof code === 'string' && NOT_CONNECTED.has(code);
    const message = error instanceof Error ? error.message : String(error);

    throw new MailTransportError(t.name, `request failed: ${message}`, {
      code: typeof code === 'string' ? code : undefined,
      retryable: true,
      delivery: notConnected ? 'not_sent' : 'unknown',
      cause: error,
    });
  } finally {
    clearTimeout(handle);

    // Settle the race's listener: a long-lived caller signal mustn't collect one per attempt.
    if (!timer.signal.aborted) timer.abort();
  }
}
