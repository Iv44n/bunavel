import { isThenable } from '@bunavel/core/internal';
import type { Context } from '../context';
import type { CorsOptions, CorsOriginItem } from './interfaces/cors-options.interface';

const DEFAULT_METHODS = 'GET,HEAD,PUT,PATCH,POST,DELETE';

/**
 * CorsOptions checked and turned into what each request needs: the fixed headers worked out
 * once, and the origin check.
 * @internal
 */
export interface CorsPolicy {
  /** CORS is off for these routes (`origin: false`, `@Cors(false)`). */
  off: boolean;
  /**
   * The Access-Control-Allow-Origin value for a request's Origin: a fixed value, or undefined
   * when the origin isn't allowed. May be a promise (an async origin function).
   */
  allow(origin: string, ctx: Context): string | undefined | Promise<string | undefined>;
  /** The allowed origin doesn't depend on the request (`'*'` or one exact origin). */
  fixed: string | undefined;
  /** Headers on every allowed response (credentials, exposed headers). */
  common: Record<string, string>;
  /** Headers on an allowed preflight, besides `common` (methods, max age, fixed allowed headers). */
  preflight: Record<string, string>;
  /** Echo Access-Control-Request-Headers (no allowedHeaders given). */
  reflectHeaders: boolean;
  preflightContinue: boolean;
  optionsSuccessStatus: number;
  /** Fields added to `Vary` on every response (the `vary` option). */
  vary: string[];
}

const list = (v: string | string[] | undefined): string | undefined =>
  v === undefined ? undefined : Array.isArray(v) ? v.join(',') : v;

/** An HTTP field name (an RFC 9110 token, without `*`), or `*` alone. */
const FIELD = /^(?:\*|[!#$%&'+.^_`|~0-9A-Za-z-]+)$/;

/** Throws at boot on options that can't work, such as `origin: '*'` with credentials. @internal */
export function corsPolicy(options: CorsOptions, where: string): CorsPolicy {
  const origin = options.origin ?? '*';
  const credentials = options.credentials === true;

  if (credentials && origin === '*') {
    throw new Error(
      `${where}: origin '*' can't be combined with credentials: browsers refuse it. ` +
        "List the origins that may send credentials, e.g. origin: ['https://app.example.com']",
    );
  }

  if (Array.isArray(origin)) {
    for (const item of origin) {
      if (item === '*')
        throw new Error(`${where}: '*' can't be part of an origin list; use origin: '*' alone`);

      if (typeof item !== 'string' && !(item instanceof RegExp))
        throw new Error(`${where}: an origin list holds strings and RegExps`);
    }
  } else if (
    typeof origin !== 'string' &&
    typeof origin !== 'boolean' &&
    typeof origin !== 'function' &&
    !(origin instanceof RegExp)
  ) {
    throw new Error(`${where}: origin must be a string, RegExp, list, function or boolean`);
  }

  const status = options.optionsSuccessStatus ?? 204;

  if (!Number.isInteger(status) || status < 200 || status > 299)
    throw new Error(`${where}: optionsSuccessStatus must be a 2xx status`);

  if (options.maxAge !== undefined && !(Number.isInteger(options.maxAge) && options.maxAge >= 0))
    throw new Error(`${where}: maxAge must be a whole number of seconds`);

  // 'A, B' and ['A', 'B'] alike; unknown (an untyped caller's number) fails below.
  const vary: unknown[] = [options.vary ?? []]
    .flat()
    .flatMap((v: unknown) => (typeof v === 'string' ? v.split(',').map((f) => f.trim()) : [v]));

  if (!vary.every((f): f is string => typeof f === 'string' && FIELD.test(f)))
    throw new Error(`${where}: vary holds header names, e.g. ['Accept-Language']`);

  // Each field once (names are case-insensitive); `*` stands for all of them.
  const fields = vary.includes('*')
    ? ['*']
    : vary.filter((f, i) => vary.findIndex((g) => g.toLowerCase() === f.toLowerCase()) === i);

  const common: Record<string, string> = {};

  if (credentials) common['access-control-allow-credentials'] = 'true';

  const exposed = list(options.exposedHeaders);

  if (exposed) common['access-control-expose-headers'] = exposed;

  const preflight: Record<string, string> = {
    'access-control-allow-methods': list(options.methods) ?? DEFAULT_METHODS,
  };
  const allowed = list(options.allowedHeaders);

  if (allowed !== undefined) preflight['access-control-allow-headers'] = allowed;

  if (options.maxAge !== undefined) preflight['access-control-max-age'] = String(options.maxAge);

  const fixed =
    origin === '*' ? '*' : typeof origin === 'string' && origin !== '' ? origin : undefined;

  return {
    off: origin === false,
    allow: allowFor(origin),
    fixed,
    common,
    preflight,
    reflectHeaders: allowed === undefined,
    preflightContinue: options.preflightContinue === true,
    optionsSuccessStatus: status,
    vary: fields,
  };
}

function allowFor(origin: NonNullable<CorsOptions['origin']>): CorsPolicy['allow'] {
  if (origin === true) return (o) => o;

  if (origin === false) return () => undefined;

  // One origin is always sent as is (other origins are refused by the browser), so the
  // header doesn't vary and natively served files can carry it.
  if (typeof origin === 'string') return () => origin;

  if (typeof origin === 'function') {
    return (o, ctx) => {
      const out = origin(o, ctx);

      return isThenable(out) ? Promise.resolve(out).then((v) => decide(v, o)) : decide(out, o);
    };
  }

  const items: CorsOriginItem[] = Array.isArray(origin) ? origin : [origin];
  const exact = new Set(items.filter((i): i is string => typeof i === 'string'));
  const patterns = items.filter((i): i is RegExp => i instanceof RegExp);

  return (o) => (exact.has(o) || patterns.some((p) => test(p, o)) ? o : undefined);
}

/** A global or sticky RegExp keeps state between test() calls: reset it first. */
function test(p: RegExp, o: string): boolean {
  p.lastIndex = 0;

  return p.test(o);
}

const decide = (v: boolean | string, o: string): string | undefined =>
  v === true ? o : typeof v === 'string' && v !== '' ? v : undefined;
