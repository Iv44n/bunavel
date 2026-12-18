import type { Attributes } from '@bunavel/core/internal';

/** The URL Bun connects to when none is given: REDIS_URL, VALKEY_URL, else localhost. */
function effectiveUrl(url: string | undefined): string {
  const env = (name: string) => process.env[name] || undefined;

  return url || env('REDIS_URL') || env('VALKEY_URL') || 'redis://localhost:6379';
}

/**
 * A Redis client's span attributes, from its URL: `db.system.name`, the database index as
 * `db.namespace` (`0` by default), and the server (none over a Unix socket). Never
 * credentials.
 */
export function redisSpanAttributes(url: string | undefined): Attributes {
  const attributes: Attributes = { 'db.system.name': 'redis', 'db.namespace': '0' };
  let parsed: URL;

  try {
    parsed = new URL(effectiveUrl(url));
  } catch {
    return attributes;
  }

  const unix = parsed.protocol.includes('unix');
  const index = /^\/(\d+)$/.exec(parsed.pathname)?.[1];

  if (!unix && index !== undefined) attributes['db.namespace'] = index;

  if (!unix && parsed.hostname) {
    attributes['server.address'] = parsed.hostname.replace(/^\[|\]$/g, '');
    attributes['server.port'] = parsed.port ? Number(parsed.port) : 6379;
  }

  return attributes;
}
