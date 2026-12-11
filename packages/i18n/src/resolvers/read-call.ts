import type { I18nCallContext } from '../interfaces/resolver.interface';

type Bag = Record<string, unknown>;

const asBag = (value: unknown): Bag | undefined =>
  typeof value === 'object' && value !== null ? (value as Bag) : undefined;

/** The request a call carries: an HTTP request's, a WebSocket message's upgrade request. */
function requestOf(ctx: I18nCallContext): Request | undefined {
  try {
    const req = (ctx as Bag).req;

    return req instanceof Request ? req : undefined;
  } catch {
    return undefined;
  }
}

/** A query parameter: `ctx.query` (HTTP), else the URL of the call's request (WebSocket upgrade). */
export function readQuery(ctx: I18nCallContext, name: string): string | undefined {
  const query = asBag((ctx as Bag).query);

  if (query) {
    const value = query[name];

    if (typeof value === 'string') return value;

    if (Array.isArray(value) && typeof value[0] === 'string') return value[0];

    return undefined;
  }

  const req = requestOf(ctx);

  if (!req) return undefined;

  const q = req.url.indexOf('?');

  return q === -1 ? undefined : (new URLSearchParams(req.url.slice(q + 1)).get(name) ?? undefined);
}

/**
 * A header: `ctx.headers` (HTTP, WebSocket), else the transport's (`getHeaders()` on NATS,
 * MQTT v5 and others), else `headers` in a message's data.
 */
export function readHeader(ctx: I18nCallContext, name: string): string | undefined {
  const bag = ctx as Bag;
  const headers = (() => {
    try {
      return bag.headers;
    } catch {
      return undefined;
    }
  })();

  if (headers instanceof Headers) return headers.get(name) ?? undefined;

  const transport = asBag(bag.transport);

  if (transport && typeof transport.getHeaders === 'function') {
    const value = fromHeaders((transport.getHeaders as () => unknown).call(transport), name);

    if (value !== undefined) return value;
  }

  return fromHeaders(asBag(bag.data)?.headers, name);
}

function fromHeaders(headers: unknown, name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;

  const bag = asBag(headers);

  if (!bag) return undefined;

  if (typeof bag.get === 'function') {
    const value = (bag.get as (k: string) => unknown).call(bag, name);

    return typeof value === 'string' && value ? value : undefined;
  }

  const lower = name.toLowerCase();

  for (const key of Object.keys(bag)) {
    if (key.toLowerCase() !== lower) continue;

    const value = bag[key];

    if (typeof value === 'string') return value;

    if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  }

  return undefined;
}

/** A cookie: `ctx.cookies` (Bun's CookieMap on HTTP), else the call's Cookie header. */
export function readCookie(ctx: I18nCallContext, name: string): string | undefined {
  const bag = ctx as Bag;
  const cookies = (() => {
    try {
      return asBag(bag.cookies);
    } catch {
      return undefined;
    }
  })();

  if (cookies && typeof cookies.get === 'function') {
    const value = (cookies.get as (k: string) => unknown).call(cookies, name);

    return typeof value === 'string' && value ? value : undefined;
  }

  const header = readHeader(ctx, 'cookie');

  if (!header) return undefined;

  for (const pair of header.split(';')) {
    const eq = pair.indexOf('=');

    if (eq !== -1 && pair.slice(0, eq).trim() === name) {
      const value = pair.slice(eq + 1).trim();

      try {
        return decodeURIComponent(value) || undefined;
      } catch {
        return value || undefined;
      }
    }
  }

  return undefined;
}

/** The authenticated user a guard set (`ctx.user`), if any. */
export function readUser(ctx: I18nCallContext): unknown {
  return (ctx as Bag).user;
}
