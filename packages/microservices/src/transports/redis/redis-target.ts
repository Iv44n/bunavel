import type { TLSOptions } from 'bun';

/** Where a connection of our own to Redis goes, read from a Redis URL. */
export interface RedisTarget {
  /** A TCP host and port, or (`unix`) a socket path. */
  hostname: string;
  port: number;
  unix: string | undefined;
  /** For Bun.connect: on for a TLS scheme or a `tls` option. */
  tls: boolean | TLSOptions | undefined;
  username: string | undefined;
  password: string | undefined;
  db: number;
  /** The URL without its credentials, for messages. */
  label: string;
}

const DEFAULT_PORT = 6379;
/** The schemes Bun's RedisClient takes, and whether they mean TLS or a socket path. */
const SCHEMES: Record<string, { tls: boolean; unix: boolean }> = {
  'redis:': { tls: false, unix: false },
  'valkey:': { tls: false, unix: false },
  'rediss:': { tls: true, unix: false },
  'valkeys:': { tls: true, unix: false },
  'redis+tls:': { tls: true, unix: false },
  'redis+unix:': { tls: false, unix: true },
  'redis+tls+unix:': { tls: true, unix: true },
};

/** A credential as given, if it isn't valid percent-encoding (a literal `%`). */
const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/**
 * Reads a Redis URL as Bun's RedisClient does: `redis://`, `valkey://`, `rediss://`,
 * `valkeys://`, `redis+tls://` (TLS), `redis+unix:///path` and `redis+tls+unix:///path`
 * (a socket), or a bare `host:port`; credentials as `user:pass@`, a database as `/db`.
 * `tls` (the transport's option) turns TLS on, or configures it, for any of them. Errors
 * never repeat the credentials.
 */
export function connectionTarget(url: string, tls: unknown): RedisTarget {
  const full = url.includes('://') ? url : `redis://${url}`;
  let parsed: URL;

  try {
    parsed = new URL(full);
  } catch {
    throw new Error('Not a Redis URL (expected redis://host:port, or host:port)');
  }

  const scheme = SCHEMES[parsed.protocol];

  if (!scheme)
    throw new Error(
      `A Redis URL starts with one of ${Object.keys(SCHEMES)
        .map((s) => `${s}//`)
        .join(', ')}, not ${parsed.protocol}//`,
    );

  const label = `${parsed.protocol}//${parsed.host}${scheme.unix ? parsed.pathname : ''}`;
  let db = 0;

  if (!scheme.unix) {
    const path = parsed.pathname.replace(/^\//, '');

    db = path === '' ? 0 : Number(path);

    if (!Number.isInteger(db) || db < 0)
      throw new Error(`Not a Redis database number in ${label}: ${path}`);
  }

  const unix = scheme.unix ? decoded(parsed.pathname) : undefined;

  if (scheme.unix && !unix) throw new Error(`A socket path is missing in ${label}`);

  return {
    // `[::1]` is a hostname for URL, not for connect().
    hostname: parsed.hostname.replace(/^\[(.*)\]$/, '$1') || 'localhost',
    port: parsed.port ? Number(parsed.port) : DEFAULT_PORT,
    unix,
    tls:
      typeof tls === 'object' && tls !== null
        ? (tls as TLSOptions)
        : tls === true || scheme.tls || undefined,
    username: parsed.username ? decoded(parsed.username) : undefined,
    // AUTH needs a password: a user alone sends none.
    password: parsed.password ? decoded(parsed.password) : undefined,
    db,
    label,
  };
}
