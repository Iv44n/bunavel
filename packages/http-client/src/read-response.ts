import { HttpResponseValidationError } from './errors/http-response-validation.error';
import { HttpStatusError } from './errors/http-status.error';
import type { HttpResponse } from './interfaces/http-response.interface';
import type { PreparedRequest } from './interfaces/prepared-request.interface';
import type { SentAttempt } from './send-attempt';
import { attemptError, type AttemptErrorContext } from './utils/attempt-error';
import { guardStream } from './utils/guard-stream';
import { readBody } from './utils/read-body';
import { readErrorBody } from './utils/read-error-body';
import { safeUrl } from './utils/safe-url';

function errorContext(req: PreparedRequest, sent: SentAttempt): AttemptErrorContext {
  return {
    method: req.method,
    url: safeUrl(sent.outgoing.url),
    outer: req.signal,
    timeout: sent.timeout,
    timeoutMs: req.timeoutMs,
    response: sent.response,
  };
}

/** A 2xx response read as the request asks, and validated by its schema. */
export async function readData(
  req: PreparedRequest,
  sent: SentAttempt,
  attempt: number,
): Promise<HttpResponse<unknown>> {
  const { response } = sent;
  const ctx = errorContext(req, sent);
  let data: unknown;

  // The attempt's signal still runs here: its abort fails the body read. That is the fetch
  // standard, but Bun's docs don't state it, so it is only probed; the timeout tests cover it.
  if (req.responseType === 'stream') {
    data = response.body ? guardStream(response.body, ctx) : null;
  } else {
    try {
      data = await readBody(response, req.responseType, req.method);
    } catch (error) {
      throw attemptError(error, ctx);
    }
  }

  if (req.schema) {
    const result = await req.schema['~standard'].validate(data);

    if (result.issues)
      throw new HttpResponseValidationError({
        method: req.method,
        url: ctx.url,
        response,
        issues: result.issues,
        data,
        attempts: attempt,
      });

    data = result.value;
  }

  return toResponse(response, data, attempt, ctx.url);
}

/**
 * The error of a non-2xx response, its body read (see readErrorBody). A body that fails to
 * read leaves the error without one, unless the caller aborted: then its reason is thrown.
 */
export async function statusError(
  req: PreparedRequest,
  sent: SentAttempt,
  attempt: number,
): Promise<HttpStatusError> {
  let body: unknown;

  try {
    body = await readErrorBody(sent.response, req.method);
  } catch {
    if (req.signal?.aborted) throw req.signal.reason;
  }

  return new HttpStatusError({
    method: req.method,
    url: safeUrl(sent.outgoing.url),
    response: sent.response,
    body,
    attempts: attempt,
  });
}

export function toResponse(
  response: Response,
  data: unknown,
  attempts: number,
  /** The request URL, for a response that has none (one a transport built). */
  url: string,
): HttpResponse<unknown> {
  return {
    status: response.status,
    statusText: response.statusText,
    ok: response.ok,
    headers: response.headers,
    url: response.url ? safeUrl(new URL(response.url)) : url,
    data,
    attempts,
    raw: response,
  };
}
