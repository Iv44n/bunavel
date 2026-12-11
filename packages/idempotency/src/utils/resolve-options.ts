import type { Context } from '@bunavel/http';
import {
  DEFAULT_LOCK_TIMEOUT,
  DEFAULT_MAX_BODY,
  DEFAULT_METHODS,
  DEFAULT_TTL,
  NEVER_STORED,
  STORED_HEADERS,
} from '../idempotency.constants';
import type {
  IdempotencyModuleOptions,
  InFlightPolicy,
} from '../interfaces/module-options.interface';
import type { ResolvedIdempotencyOptions } from '../interfaces/resolved-options.interface';

const where = 'IdempotencyModule';

/** A positive number of ms, or the fallback. */
export function checkMs(value: unknown, fallback: number, name: string): number {
  if (value === undefined) return fallback;

  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
    throw new TypeError(`${where}: ${name} must be a positive number of ms, got ${String(value)}`);

  return value;
}

export function checkInFlight(value: unknown, name = 'inFlight'): InFlightPolicy {
  if (value === undefined || value === 'reject') return 'reject';

  if (typeof value === 'object' && value !== null) {
    const v = value as { wait?: unknown; interval?: unknown };

    checkMs(v.wait, 0, `${name}.wait`);

    if (v.interval !== undefined) checkMs(v.interval, 0, `${name}.interval`);

    return value as InFlightPolicy;
  }

  throw new TypeError(`${where}: ${name} must be 'reject' or { wait: ms }`);
}

/** The id of `ctx.user`, for the default scope. */
export function defaultScope(ctx: Context): string | undefined {
  const user = ctx.user as Record<string, unknown> | null | undefined;

  if (user === undefined || user === null) return undefined;

  const id = user.id ?? user.sub ?? user.userId;

  if (typeof id === 'string' || typeof id === 'number' || typeof id === 'bigint') return String(id);

  // A user without an id would put every user in one scope: refuse rather than mix them.
  throw new Error(
    `${where}: ctx.user has no id, sub or userId; pass scope: (ctx) => ... to say whose keys these are`,
  );
}

export function resolveOptions(o: IdempotencyModuleOptions = {}): ResolvedIdempotencyOptions {
  const header = o.header ?? 'Idempotency-Key';

  if (typeof header !== 'string' || !/^[A-Za-z0-9-]+$/.test(header))
    throw new TypeError(`${where}: header must be a header name, got ${String(header)}`);

  const methods = (o.methods ?? DEFAULT_METHODS).map((m) => String(m).toUpperCase());
  const maxBodySize = o.maxBodySize ?? DEFAULT_MAX_BODY;

  if (!Number.isInteger(maxBodySize) || maxBodySize < 0)
    throw new TypeError(`${where}: maxBodySize must be a number of bytes >= 0`);

  const maxRequestBodySize = o.maxRequestBodySize ?? 10 * 1024 * 1024;

  if (!Number.isInteger(maxRequestBodySize) || maxRequestBodySize < 0)
    throw new TypeError(`${where}: maxRequestBodySize must be a number of bytes >= 0`);

  const retryable = o.retryableStatuses ?? [408, 409, 423, 425, 429];

  if (
    !Array.isArray(retryable) ||
    !retryable.every((s) => Number.isInteger(s) && s >= 100 && s < 600)
  )
    throw new TypeError(`${where}: retryableStatuses must be a list of HTTP statuses`);

  if (o.fingerprint !== undefined && o.fingerprint !== false && typeof o.fingerprint !== 'function')
    throw new TypeError(`${where}: fingerprint must be false or a function`);

  if (o.scope !== undefined && typeof o.scope !== 'function')
    throw new TypeError(`${where}: scope must be a function`);

  const headers = new Set(STORED_HEADERS);

  for (const h of o.headers ?? []) {
    const name = String(h).toLowerCase();

    if (NEVER_STORED.has(name)) throw new TypeError(`${where}: the ${name} header is never stored`);

    headers.add(name);
  }

  return {
    store: o.store,
    ttl: checkMs(o.ttl, DEFAULT_TTL, 'ttl'),
    header: header.toLowerCase(),
    required: o.required === true,
    methods: new Set(methods),
    fingerprint: o.fingerprint,
    scope: o.scope ?? defaultScope,
    lockTimeout: checkMs(o.lockTimeout, DEFAULT_LOCK_TIMEOUT, 'lockTimeout'),
    inFlight: checkInFlight(o.inFlight),
    maxBodySize,
    storeClientErrors: o.storeClientErrors ?? true,
    retryableStatuses: new Set(retryable),
    maxRequestBodySize,
    maxHeldWork: checkMs(o.maxHeldWork, 10_000, 'maxHeldWork'),
    headers,
    docsUrl: o.docsUrl,
    onEvent: o.onEvent,
  };
}
