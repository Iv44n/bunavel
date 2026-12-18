import type { HttpCaptureOptions } from '../interfaces/http-capture-options.interface';
import type { ResolvedHttpCapture } from '../interfaces/resolved-http-capture.interface';
import { isSecretHeader } from './capture-headers';

const PREFIX = 'TelemetryModule: tracing.capture';
/** A header name: RFC 9110's token (`tchar`s only). */
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** Refuses keys an options object doesn't have (a typo). */
function known(value: object, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) throw new Error(`${PREFIX}${path} has no option '${key}'`);
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A list of header names, lowercased and without repeats. A name that reads as a secret as
 * written (`X-SecretKey`: its camelCase counts) goes into `secret`, lowercased.
 */
function names(value: unknown, path: string, secret: Set<string>): string[] {
  if (value === undefined) return [];

  if (!Array.isArray(value)) throw new Error(`${PREFIX}.${path} must be an array of header names`);

  const out = new Set<string>();

  for (const n of value as unknown[]) {
    if (typeof n !== 'string' || n === '')
      throw new Error(`${PREFIX}.${path} must be an array of non-empty strings`);

    // Checked as given: a name with spaces around it isn't a header name either.
    if (!TOKEN.test(n))
      throw new Error(`${PREFIX}.${path}: '${n}' is not a header name (RFC 9110 token)`);

    const name = n.toLowerCase();

    out.add(name);

    if (isSecretHeader(n)) secret.add(name);
  }

  return [...out];
}

function hook<T>(value: T | undefined, path: string): T | undefined {
  if (value !== undefined && typeof value !== 'function')
    throw new Error(`${PREFIX}.${path} must be a function`);

  return value;
}

/** `tracing.capture` validated: undefined when off, or when it lists and hooks nothing. */
export function captureOf(
  input: HttpCaptureOptions | false | undefined,
): ResolvedHttpCapture | undefined {
  if (input === undefined || input === false) return undefined;

  if (!isObject(input)) throw new Error(`${PREFIX} must be options or false`);

  known(input, ['headers', 'onRequest', 'onResponse'], '');

  const headers: unknown = input.headers;

  if (headers !== undefined && !isObject(headers))
    throw new Error(`${PREFIX}.headers must be { request?: string[], response?: string[] }`);

  if (headers) known(headers, ['request', 'response'], '.headers');

  const h = (headers ?? {}) as { request?: unknown; response?: unknown };
  const secretHeaders = new Set<string>();
  const resolved: ResolvedHttpCapture = {
    requestHeaders: names(h.request, 'headers.request', secretHeaders),
    responseHeaders: names(h.response, 'headers.response', secretHeaders),
    secretHeaders,
    onRequest: hook(input.onRequest, 'onRequest'),
    onResponse: hook(input.onResponse, 'onResponse'),
  };
  const anything =
    resolved.requestHeaders.length > 0 ||
    resolved.responseHeaders.length > 0 ||
    resolved.onRequest !== undefined ||
    resolved.onResponse !== undefined;

  return anything ? resolved : undefined;
}
