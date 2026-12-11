import type { SessionModuleOptions } from '../interfaces/module-options.interface';
import type { ResolvedSessionOptions } from '../interfaces/resolved-options.interface';
import { DEFAULT_COOKIE, DEFAULT_TTL } from '../session.constants';

const where = 'SessionModule';

function ms(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;

  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
    throw new TypeError(`${where}: ${name} must be a positive number of ms, got ${String(value)}`);

  return value;
}

export function resolveOptions(o: SessionModuleOptions): ResolvedSessionOptions {
  if (o === null || typeof o !== 'object') throw new TypeError(`${where}: options are required`);

  const secrets = o.secrets ?? (o.secret === undefined ? [] : [o.secret]);

  if (o.secret !== undefined && o.secrets !== undefined)
    throw new TypeError(`${where}: pass secret or secrets, not both`);

  if (!Array.isArray(secrets) || secrets.length === 0)
    throw new TypeError(`${where}: a secret (or secrets, newest first) is required`);

  for (const s of secrets)
    if (typeof s !== 'string' || s.length < 32)
      throw new TypeError(`${where}: each secret must be a string of at least 32 characters`);

  const c = o.cookie ?? {};
  const name = c.name ?? DEFAULT_COOKIE;

  if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name))
    throw new TypeError(`${where}: cookie.name must be a cookie name, got ${String(name)}`);

  const secure = c.secure ?? process.env.NODE_ENV === 'production';
  const sameSite = c.sameSite ?? 'lax';

  if (!['strict', 'lax', 'none'].includes(sameSite))
    throw new TypeError(`${where}: cookie.sameSite must be strict, lax or none`);

  if (sameSite === 'none' && !secure)
    throw new TypeError(`${where}: cookie.sameSite 'none' needs cookie.secure`);

  if (c.partitioned && !secure)
    throw new TypeError(`${where}: cookie.partitioned needs cookie.secure`);

  if (name.startsWith('__Secure-') && !secure)
    throw new TypeError(`${where}: a '__Secure-' cookie needs secure`);

  if (name.startsWith('__Host-') && (!secure || c.domain !== undefined || (c.path ?? '/') !== '/'))
    throw new TypeError(`${where}: a '__Host-' cookie needs secure, no domain and path '/'`);

  const ttl = ms(o.ttl, 'ttl') ?? DEFAULT_TTL;

  if (c.maxAge !== undefined && c.maxAge !== null && !(Number.isInteger(c.maxAge) && c.maxAge > 0))
    throw new TypeError(`${where}: cookie.maxAge must be a positive number of seconds, or null`);

  return {
    store: o.store,
    secrets,
    cookie: {
      name,
      maxAge: c.maxAge === undefined ? Math.ceil(ttl / 1000) : c.maxAge,
      sameSite,
      secure,
      httpOnly: c.httpOnly ?? true,
      domain: c.domain,
      path: c.path ?? '/',
      partitioned: c.partitioned === true,
    },
    ttl,
    rolling: o.rolling === true,
    saveUninitialized: o.saveUninitialized === true,
    idleTimeout: ms(o.idleTimeout, 'idleTimeout'),
    absoluteTimeout: ms(o.absoluteTimeout, 'absoluteTimeout'),
    schema: o.schema,
  };
}
