import type { Instrumentation, ObservedCall } from '@bunavel/core/internal';

/**
 * A CLIENT call for one attempt, when the app observes calls (a TelemetryModule, a
 * LoggerModule): named after the method, with the attributes `trace.fetch()` sets plus
 * `http.request.resend_count` on retries, and the trace context (`traceparent`,
 * `tracestate`, the request id) written into `headers`. Undefined otherwise, at the cost
 * of one property read.
 */
export function beginClientSpan(
  instrumentation: Instrumentation | undefined,
  method: string,
  url: URL,
  attempt: number,
  headers: Headers,
): ObservedCall | undefined {
  if (!instrumentation?.active) return undefined;

  const call = instrumentation.begin({
    kind: 'client',
    op: 'fetch',
    name: method,
    attributes: {
      'http.request.method': method,
      'url.full': `${url.protocol}//${url.host}${url.pathname}`,
      'server.address': url.hostname,
      'server.port': Number(url.port || (url.protocol === 'https:' ? 443 : 80)),
      'http.request.resend_count': attempt > 1 ? attempt - 1 : undefined,
    },
  });

  if (call) instrumentation.inject((key, value) => headers.set(key, value), call);

  return call;
}
