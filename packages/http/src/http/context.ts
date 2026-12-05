import type { BunRequest, Server } from 'bun';

/**
 * App-wide type registry. Augment it once to type `ctx.user` everywhere:
 *
 *   declare module 'bunavel' {
 *     interface Register { user: { id: string; email: string; role: 'admin' | 'member' } }
 *   }
 */
// biome-ignore lint: augmented by apps
export interface Register {}

/** The authenticated user type, from `Register['user']` (unknown until registered). */
export type User = Register extends { user: infer U } ? U : unknown;

/**
 * One allocation per request, shared by guards, interceptors, filters and the
 * handler (Nest allocates an ExecutionContextHost per stage). Everything beyond
 * the request itself is lazy.
 */
export class Context {
  /** Set by the validator when the route declares a body schema. */
  body: unknown = undefined;
  /** Set by an authentication guard (like Passport's req.user); undefined when anonymous. */
  user: User | undefined = undefined;
  /** Set when the route has a params/query schema; otherwise read lazily. */
  _params: unknown = undefined;
  _query: unknown = undefined;
  _status = 0;
  _headers: Headers | undefined = undefined;
  private _state: Map<unknown, unknown> | undefined = undefined;
  private _bodyCache: Promise<unknown> | undefined = undefined;
  /**
   * Set on mount routes: middleware may read the body, and the mounted handler
   * still needs the original stream, so reads go through a clone.
   * @internal
   */
  _cloneBody = false;

  constructor(
    readonly req: BunRequest,
    readonly server: Server<unknown>,
    /** The route's metadata (controller class, handler name, custom metadata). */
    readonly route: RouteInfo,
  ) {}

  get params(): unknown {
    return this._params ?? this.req.params;
  }

  get query(): unknown {
    return (this._query ??= parseQuery(this.req.url));
  }

  get headers(): Headers {
    return this.req.headers;
  }

  get cookies(): Bun.CookieMap {
    return this.req.cookies;
  }

  /** Per-request bag for guards/interceptors to pass data (e.g. the auth user). */
  get state(): Map<unknown, unknown> {
    return (this._state ??= new Map());
  }

  status(code: number): this {
    this._status = code;
    return this;
  }

  header(name: string, value: string): this {
    (this._headers ??= new Headers()).set(name, value);
    return this;
  }

  /** Parse the body once; later calls (validator, then handler) reuse it. */
  readBody(): Promise<unknown> {
    if (this._bodyCache) return this._bodyCache;
    if (!this._cloneBody) return (this._bodyCache = parseBody(this.req));
    // Cloned now (before the mount reads the stream), but a consumed body rejects, not throws.
    try {
      return (this._bodyCache = parseBody(this.req.clone()));
    } catch (error) {
      return (this._bodyCache = Promise.reject(error));
    }
  }

  ip(): string | undefined {
    return this.server.requestIP(this.req)?.address;
  }
}

export interface RouteInfo {
  controller: Function;
  handler: string;
  method: string;
  path: string;
  metadata: ReadonlyMap<unknown, unknown>;
}

function parseQuery(url: string): Record<string, string> {
  const q = url.indexOf('?');
  if (q === -1) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(url.slice(q + 1))) out[k] = v;
  return out;
}

async function parseBody(req: Request): Promise<unknown> {
  const type = req.headers.get('content-type') ?? '';
  // Bun's native req.json() is measurably faster than text() + JSON.parse.
  if (type.includes('json')) return req.json();
  if (type.includes('form')) {
    const form = await req.formData();
    const out: Record<string, unknown> = {};
    for (const [k, v] of form) out[k] = v;
    return out;
  }
  return req.text();
}
