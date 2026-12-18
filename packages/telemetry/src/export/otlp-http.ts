import { untracedFetch } from '../trace/traced-fetch';
import type { OtlpExportSettings } from '../interfaces/otlp-settings.interface';
import type { ExportResult } from '../interfaces/span-exporter.interface';
import { OTLP_GZIP_LEVEL } from '../telemetry.constants';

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

/** Header names lower-cased, so ours replace a caller's `Content-Type` rather than join it. */
export function lowerCaseHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};

  for (const key in headers) out[key.toLowerCase()] = headers[key]!;

  return out;
}

/**
 * The request body and its headers: gzipped (Bun.gzipSync) with `Content-Encoding: gzip`
 * when `compression` is `'gzip'`, as is otherwise.
 */
export function otlpRequest(
  settings: OtlpExportSettings,
  body: string | Uint8Array<ArrayBuffer>,
  contentType: string,
): { body: string | Uint8Array<ArrayBuffer>; headers: Record<string, string> } {
  const headers: Record<string, string> = {
    ...lowerCaseHeaders(settings.headers),
    'content-type': contentType,
  };

  if (settings.compression !== 'gzip') {
    // A caller's Content-Encoding would claim an encoding the body doesn't have.
    delete headers['content-encoding'];

    return { body, headers };
  }

  return {
    body: Bun.gzipSync(body, { level: OTLP_GZIP_LEVEL }),
    headers: { ...headers, 'content-encoding': 'gzip' },
  };
}

/**
 * POSTs one OTLP/HTTP request with fetch (gzipped when `compression` is `'gzip'`), within
 * `timeoutMs` (and `signal`). 2xx is success; 429, 502, 503, 504 and network errors are
 * retryable, except a refused connection (nothing listens: retrying within the same export
 * only delays it); other statuses are not.
 */
export async function postOtlp(
  settings: OtlpExportSettings,
  body: string | Uint8Array<ArrayBuffer>,
  contentType: string,
  signal?: AbortSignal,
): Promise<ExportResult> {
  const { url } = settings;
  const timeout = AbortSignal.timeout(settings.timeoutMs);

  try {
    const request = otlpRequest(settings, body, contentType);
    const res = await untracedFetch(url, {
      method: 'POST',
      headers: request.headers,
      body: request.body,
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
