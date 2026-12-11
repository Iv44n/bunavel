import { untracedFetch } from '../trace/traced-fetch';
import type { ExportResult } from '../interfaces/span-exporter.interface';

/** Status codes OTLP/HTTP says to retry (with Retry-After when the server sends it). */
const RETRYABLE = new Set([429, 502, 503, 504]);

function retryAfter(res: Response): number | undefined {
  const value = res.headers.get('retry-after');

  if (!value) return undefined;

  const seconds = Number(value);

  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);

  const date = Date.parse(value);

  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

/**
 * POSTs one OTLP/HTTP request with fetch, within `timeoutMs` (and `signal`). 2xx is success;
 * 429, 502, 503, 504 and network errors are retryable, except a refused connection (nothing
 * listens: retrying within the same export only delays it); other statuses are not.
 */
export async function postOtlp(
  url: string,
  headers: Record<string, string>,
  body: string | Uint8Array,
  contentType: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ExportResult> {
  const timeout = AbortSignal.timeout(timeoutMs);

  try {
    const res = await untracedFetch(url, {
      method: 'POST',
      headers: { ...headers, 'content-type': contentType },
      body,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });

    // Read the body either way, so the connection is reused.
    await res.arrayBuffer().catch(() => undefined);

    if (res.ok) return { ok: true };

    return {
      ok: false,
      retryable: RETRYABLE.has(res.status),
      retryAfterMs: retryAfter(res),
      error: new Error(`OTLP export to ${url} failed: HTTP ${res.status}`),
    };
  } catch (error) {
    const refused = (error as { code?: unknown } | null)?.code === 'ECONNREFUSED';

    return { ok: false, retryable: !signal?.aborted && !refused, error };
  }
}

/** OTEL_EXPORTER_OTLP_HEADERS: `key=value,key2=value2`, values URL-decoded. */
export function parseHeaders(value: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};

  if (!value) return out;

  for (const pair of value.split(',')) {
    const i = pair.indexOf('=');

    if (i <= 0) continue;

    const key = pair.slice(0, i).trim();
    let v = pair.slice(i + 1).trim();

    try {
      v = decodeURIComponent(v);
    } catch {}

    if (key) out[key.toLowerCase()] = v;
  }

  return out;
}
