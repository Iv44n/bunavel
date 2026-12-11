import type { ObservedCall } from './observed-call';

/** The path of a request URL, without the query. */
function pathOf(url: string): string {
  const start = url.indexOf('/', url.indexOf('://') + 3);

  if (start === -1) return '/';

  const q = url.indexOf('?', start);

  return q === -1 ? url.slice(start) : url.slice(start, q);
}

/** Characters a path segment may hold as they are (RFC 3986 pchar). */
const PCHAR = /^[\w.~!$&'()*+,;=:@-]*$/;

/** A route template split once: literal text, and the param names between. */
type Template = { literals: string[]; params: string[] } | string | null;
const templates = new Map<string, Template>();
const MAX_TEMPLATES = 10_000;

function compile(route: string): Template {
  if (route.includes('*')) return null;

  if (!route.includes(':')) return route;

  const literals: string[] = [];
  const params: string[] = [];
  let text = '';

  for (const segment of route.split('/')) {
    if (segment === '' && text === '' && literals.length === 0) continue;

    text += '/';

    if (segment.charCodeAt(0) === 58 /* : */) {
      literals.push(text);
      params.push(segment.slice(1));
      text = '';
    } else text += segment;
  }

  literals.push(text);

  return { literals, params };
}

/**
 * The path rebuilt from the route template and its params (`/users/:id` + `{ id: '7' }`):
 * Bun has them parsed already, while reading `req.url` builds the whole URL string. Params
 * with characters a path can't hold are percent-encoded. Undefined when it can't be.
 */
function fromRoute(route: string, req: Request): string | undefined {
  let t = templates.get(route);

  if (t === undefined) {
    t = compile(route);

    if (templates.size < MAX_TEMPLATES) templates.set(route, t);
  }

  if (t === null) return undefined;

  if (typeof t === 'string') return t;

  const params = (req as { params?: Record<string, string> }).params;

  if (!params) return undefined;

  let out = t.literals[0]!;

  for (let i = 0; i < t.params.length; i++) {
    const value = params[t.params[i]!];

    if (value === undefined) return undefined;

    out += (PCHAR.test(value) ? value : encodeURIComponent(value)) + t.literals[i + 1]!;
  }

  return out;
}

/** What observers may want from an HTTP request, read only when one asks. */
export class HttpDetails {
  /** The URL's path, without the query. */
  readonly path: string;
  private ua: string | null | undefined;

  constructor(
    private readonly req: Request,
    route: unknown,
  ) {
    this.path = (typeof route === 'string' ? fromRoute(route, req) : undefined) ?? pathOf(req.url);
  }

  /** The User-Agent header (reading it materializes the request's headers). */
  get userAgent(): string | undefined {
    if (this.ua === undefined) this.ua = this.req.headers.get('user-agent');

    return this.ua ?? undefined;
  }
}

/**
 * An observed HTTP request's path and user agent, computed on first use and kept: reading a
 * Bun request's URL and headers costs (it materializes them), so observers that don't need
 * them never pay. The path comes from the route template and params when the route has
 * one, else from the URL. Undefined for calls that aren't HTTP requests.
 */
export function httpDetails(call: ObservedCall): HttpDetails | undefined {
  const req = call.request;

  if (!req) return undefined;

  return (call.http ??= new HttpDetails(req, call.attributes['http.route']));
}
