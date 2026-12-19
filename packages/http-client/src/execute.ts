import type { Instrumentation } from '@bunavel/core/internal';
import { sleep } from '@bunavel/resilience/internal';
import { HttpClientError } from './errors/http-client.error';
import { InterceptorFailure } from './interceptor-failure';
import type { HttpResponse } from './interfaces/http-response.interface';
import type { OutgoingRequest } from './interfaces/outgoing-request.interface';
import type { PreparedRequest } from './interfaces/prepared-request.interface';
import { readData, statusError, toResponse } from './read-response';
import { sendAttempt, type AttemptState, type SentAttempt } from './send-attempt';
import { retryDelay } from './utils/retry-delay';
import { shouldThrow } from './utils/should-throw';

/**
 * How one attempt ended: a response to return, or an error, with a response to fall back on
 * when it isn't retried. `own`: the error was made for this attempt (not thrown by an
 * interceptor), so it may be retried and gets the request's `attempts`.
 */
type Outcome =
  | { response: HttpResponse<unknown> }
  | { error: unknown; own: boolean; response?: HttpResponse<unknown> };

/**
 * Sends a request, retrying as its retry options allow: each retry waits for the backoff (or
 * the response's `Retry-After`), and the wait ends early, with the abort reason, when the
 * caller's signal or the call's aborts. Interceptors' `onError` run once, with the error
 * the request finally fails with.
 */
export async function execute(
  req: PreparedRequest,
  instrumentation: Instrumentation | undefined,
): Promise<HttpResponse<unknown>> {
  const attempts = req.retry?.attempts ?? 1;
  const state: AttemptState = { replayable: true };

  for (let attempt = 1; ; attempt++) {
    const outcome = await runAttempt(req, attempt, instrumentation, state);

    if (!('error' in outcome)) return outcome.response;

    const { error, own } = outcome;
    let wait: number | undefined;

    try {
      wait =
        own && attempt < attempts && state.replayable && error instanceof HttpClientError
          ? retryDelay(req.retry!, error, attempt)
          : undefined;
    } catch (thrown) {
      // A retryIf or backoff that threw: the request fails with that.
      return fail(req, thrown, attempt, false, state.outgoing);
    }

    if (wait === undefined) {
      if (outcome.response) return outcome.response;

      return fail(req, error, attempt, own, state.outgoing);
    }

    try {
      await sleep(wait, req.signal);
    } catch (reason) {
      return fail(req, reason, attempt, false, state.outgoing);
    }
  }
}

/**
 * Throws `error` after interceptors' `onError`. One that throws is skipped: the others still
 * run, and the request fails with its own error.
 */
async function fail(
  req: PreparedRequest,
  error: unknown,
  attempt: number,
  own: boolean,
  outgoing: OutgoingRequest | undefined,
): Promise<never> {
  if (own && error instanceof HttpClientError) error.attempts = attempt;

  if (outgoing)
    for (const interceptor of req.interceptors) {
      try {
        await interceptor.onError?.(error, outgoing);
      } catch {
        // An error hook's own failure never replaces the request's error.
      }
    }

  throw error;
}

function failure(error: unknown): Outcome {
  return error instanceof InterceptorFailure
    ? { error: error.error, own: false }
    : { error, own: true };
}

async function runAttempt(
  req: PreparedRequest,
  attempt: number,
  instrumentation: Instrumentation | undefined,
  state: AttemptState,
): Promise<Outcome> {
  let sent: SentAttempt;

  try {
    sent = await sendAttempt(req, attempt, instrumentation, state);
  } catch (error) {
    return failure(error);
  }

  const { response } = sent;

  try {
    if (response.ok) return { response: await readData(req, sent, attempt) };

    // A non-2xx response's body is read as its error's, whether it throws or is returned.
    const error = await statusError(req, sent, attempt);

    if (shouldThrow(req.throwOnStatus, response.status)) return { error, own: true };

    return { error, own: true, response: toResponse(response, error.body, attempt, error.url) };
  } catch (error) {
    return failure(error);
  }
}
