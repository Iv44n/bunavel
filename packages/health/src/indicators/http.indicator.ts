import { HealthCheckError } from '../errors/health-check.error';
import type { HealthIndicator, IndicatorOptions } from '../interfaces/indicator.interface';
import { defineIndicator } from '../utils/define-indicator';

export interface HttpCheckOptions extends IndicatorOptions {
  /** Status(es) that count as up, or a predicate. Default: any 2xx. */
  expectStatus?: number | number[] | ((status: number) => boolean);
  method?: string;
  headers?: RequestInit['headers'];
  /** Default `'follow'`; the final response's status is checked. */
  redirect?: RequestInit['redirect'];
}

/**
 * `fetch(url)` with the timeout as its AbortSignal; up when the status matches
 * `expectStatus`. The body is discarded. Neither the URL (it may carry a token) nor the
 * host is reported: a failed request reports only its error code. Default name: `http`.
 */
export function httpCheck(url: string | URL, options: HttpCheckOptions = {}): HealthIndicator {
  const target = new URL(url); // a malformed URL fails at boot
  const { expectStatus, method = 'GET', headers, redirect } = options;
  const accepts =
    typeof expectStatus === 'function'
      ? expectStatus
      : expectStatus === undefined
        ? (s: number) => s >= 200 && s < 300
        : Array.isArray(expectStatus)
          ? (s: number) => expectStatus.includes(s)
          : (s: number) => s === expectStatus;

  return defineIndicator('httpCheck()', 'http', options, async (ctx) => {
    let res: Response;

    try {
      res = await fetch(target, { method, headers, redirect, signal: ctx.signal });
    } catch (error) {
      if (ctx.signal.aborted) throw error;

      // Only the code: Bun's messages can name the host (DNS failures, TLS errors).
      const code = (error as { code?: unknown }).code;
      const label = typeof code === 'string' && code !== '' ? code : 'fetch failed';

      throw Object.assign(new Error(label), typeof code === 'string' ? { code } : {});
    }

    await res.body?.cancel().catch(() => {});

    if (!accepts(res.status))
      throw new HealthCheckError(`unexpected status ${res.status}`, { statusCode: res.status });

    return { statusCode: res.status };
  });
}
