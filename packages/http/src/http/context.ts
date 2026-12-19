import type { RequestScope } from '@bunavel/core';
import { abortFor, CallAbort } from '@bunavel/core/internal';
import type { BunRequest, Server } from 'bun';
import { untrackedHeld } from './compiler/held-scopes';
import { BadRequestException } from './exceptions/http-exceptions';
import { HttpException } from './exceptions/http.exception';
import { type BodySource, limitBody } from './upload/body-limit';
import { isMultipart } from './upload/extract-upload';
import type { RequestFormData } from './upload/upload.interface';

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
 * One allocation per request, shared by guards, interceptors, filters and the handler, rather
 * than one per stage. Everything beyond the request itself is lazy.
 */
export class Context {
  /** Set by the validator when the route declares a body schema. */
  body: unknown = undefined;
  /** Set when the route declares `files`: the uploaded files, by field name. */
  files: unknown = undefined;
  /** Set by an authentication guard (like Passport's req.user); undefined when anonymous. */
  user: User | undefined = undefined;
  /** Set by the `requestId()` middleware: the request's X-Request-Id (incoming or generated). */
  requestId: string | undefined = undefined;
  /** Set when the route has a params/query schema; otherwise read lazily. */
  _params: unknown = undefined;
  _query: unknown = undefined;
  _status = 0;
  _headers: Headers | undefined = undefined;
  /** @internal The request's observed call (logs, spans), when the app observes calls. */
  _observed: unknown = undefined;
  private _state: Map<unknown, unknown> | undefined = undefined;
  private _bodyCache: Promise<unknown> | undefined = undefined;
  private _formCache: Promise<RequestFormData> | undefined = undefined;
  /** A body parsed elsewhere from the same bytes, for readBody()/formData() (see _shareBody). */
  declare private _sharedBody: Promise<unknown> | undefined;
  declare private _sharedForm: Promise<RequestFormData> | undefined;
  /**
   * Set on mount routes: middleware may read the body, and the mounted handler
   * still needs the original stream, so reads go through a clone.
   * @internal
   */
  _cloneBody = false;
  /**
   * This request's provider instances. Only routes that use request-scoped providers set
   * it (declared, not initialized, so other routes don't pay for the field).
   * @internal
   */
  declare _scope: RequestScope | undefined;
  /**
   * The request's abort state, once something needs more than the client's signal.
   * @internal
   */
  declare _call: CallAbort | undefined;
  /** @internal The handler the pipeline calls (see markHandler). */
  declare _handlerSelf: object | undefined;
  /** @internal */
  declare _handlerKey: string | symbol | undefined;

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

  /**
   * The request's one signal: aborts when the client disconnects, when an interceptor's
   * `next({ signal })` signal aborts, or when a `@Timeout` on the handler gives up. Pass it to
   * long waits (SSE sources, upstream fetches, drivers that take one).
   */
  get signal(): AbortSignal {
    return abortFor(this, this._callAbort()).signal;
  }

  /** Whether the request was aborted (see `signal`), without building the signal. */
  get aborted(): boolean {
    const call = this._call;

    return call ? abortFor(this, call).aborted : this.req.signal.aborted;
  }

  /** A checkpoint: throws the abort's reason if the request was aborted. */
  throwIfAborted(): void {
    const call = this._call;

    if (call) abortFor(this, call).throwIfAborted();
    else if (this.req.signal.aborted) throw this.req.signal.reason;
  }

  /**
   * @internal A framework checkpoint (before a guard, validation, an interceptor, the
   * handler): the call's aborts once its state exists, and the client's own signal only with
   * `client` (@CancelOnDisconnect()). Bun builds a request's signal when it is first read,
   * so a route that never asks pays nothing for it.
   */
  _checkpoint(client: boolean): void {
    const call = this._call;

    if (call) abortFor(this, call).throwIfAborted();
    else if (client && this.req.signal.aborted) throw this.req.signal.reason;
  }

  /** @internal */
  get _baseSignal(): AbortSignal {
    return this.req.signal;
  }

  /** @internal */
  _callAbort(): CallAbort {
    let call = this._call;

    if (call) return call;

    call = this._call = new CallAbort(this.req.signal);
    // A route without a RequestScope: close() still waits for work an abort leaves running.
    const held = untrackedHeld.get(this.route);

    if (held) call.onHold = () => held.track(this);

    return call;
  }

  /**
   * The body was read through readBody() or formData(), so both can be called again (the
   * result is cached). False when nothing read it yet, or when code read `ctx.req` directly,
   * which leaves `ctx.req.bodyUsed` true and the body gone for anyone after it.
   */
  get bodyCached(): boolean {
    return this._bodyCache !== undefined || this._formCache !== undefined;
  }

  /**
   * Parse the body once; later calls (validator, then handler) reuse it. JSON is parsed,
   * forms become an object (files as Bun `File`s), anything else is text.
   */
  readBody(): Promise<unknown> {
    if (this._bodyCache) return this._bodyCache;

    const type = this.req.headers.get('content-type') ?? '';

    // Shares the parsed FormData with formData() (and the upload validator).
    if (!type.includes('json') && type.includes('form'))
      return (this._bodyCache = this.formData().then(formToObject));

    if (this._sharedBody) return (this._bodyCache = this.takeShared(this._sharedBody));

    try {
      const source = this.bodySource();

      return (this._bodyCache =
        source instanceof Promise
          ? source.then((r) => readAs(r, type), malformed())
          : readAs(source, type));
    } catch (error) {
      return (this._bodyCache = Promise.reject(error));
    }
  }

  /**
   * Hands readBody() (`body`) or formData() (`form`) a body parsed already from a clone's
   * bytes, within the route's body limit (the idempotency fingerprint reads one), so they
   * don't parse it again. Nothing counts as read until they are called (`bodyCached` stays
   * false, and code reading `ctx.req` first still gets the body).
   * @internal
   */
  _shareBody(body: { value: unknown } | undefined, form?: RequestFormData): void {
    if (body) this._sharedBody ??= Promise.resolve(body.value);

    if (form) this._sharedForm ??= Promise.resolve(form);
  }

  /**
   * A shared body, taken the way an unshared read would go: a body `ctx.req` read already
   * throws, and taking it uses the request's own body up (except on mounts, which read a
   * clone), so a later direct read fails just as it would without the share.
   */
  private takeShared<T>(value: Promise<T>): Promise<T> {
    if (this.req.bodyUsed) return Promise.reject(new BodyConsumedError());

    if (!this._cloneBody) this.req.arrayBuffer().catch(() => {});

    return value;
  }

  /** The body as Bun's native `FormData` (multipart or urlencoded), parsed once. */
  formData(): Promise<RequestFormData> {
    if (this._formCache) return this._formCache;

    if (this._sharedForm) return (this._formCache = this.takeShared(this._sharedForm));

    try {
      const source = this.bodySource();

      return (this._formCache = (
        source instanceof Promise ? source.then((r) => r.formData()) : source.formData()
      ).catch(malformed(isMultipart(this.req) ? 'Malformed multipart body' : undefined)));
    } catch (error) {
      return (this._formCache = Promise.reject(error));
    }
  }

  /**
   * The request to read the body from: a clone on mounts (cloned now, before the mounted
   * handler reads the stream; a consumed body throws), capped by the route's body limit.
   */
  private bodySource(): BodySource | Promise<BodySource> {
    if (this.req.bodyUsed) throw new BodyConsumedError();

    const req = this._cloneBody ? this.req.clone() : this.req;
    const limit = this.route.maxBodySize;

    return limit === undefined ? req : limitBody(req, limit);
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
  /** The API version the route answers (app.enableVersioning()); undefined when unversioned or VERSION_NEUTRAL. */
  version?: string | undefined;
  /** Largest body the route reads, in bytes (`maxBodySize`, or derived from `files`). */
  maxBodySize?: number | undefined;
  /** An @Sse() route: its result is an event source, streamed rather than serialized. */
  sse?: boolean | undefined;
  /**
   * @internal The app the route belongs to (its DI container), so per-app hooks (validation
   * messages, translations) find their app from a call.
   */
  app?: object | undefined;
}

function parseQuery(url: string): Record<string, string> {
  const q = url.indexOf('?');

  if (q === -1) return {};

  const out: Record<string, string> = {};

  for (const [k, v] of new URLSearchParams(url.slice(q + 1))) out[k] = v;

  return out;
}

/**
 * Thrown when the request body was already consumed (middleware read `ctx.req` directly):
 * a server bug, so it answers a logged 500 rather than a 400.
 */
export class BodyConsumedError extends TypeError {
  constructor() {
    super('Request body was already read; read it with ctx.readBody() or ctx.formData()');
    this.name = 'BodyConsumedError';
  }
}

/**
 * Malformed JSON, form data, or a body cut off mid-stream is the client's fault: a 400.
 * HttpExceptions (a 413 from the body limit) and a consumed body keep their own status.
 */
const malformed =
  (message = 'Malformed request body') =>
  (error: unknown): never => {
    if (error instanceof HttpException || error instanceof BodyConsumedError) throw error;

    throw new BadRequestException(message, { cause: error });
  };

// Bun's native req.json() is measurably faster than text() + JSON.parse.
const readAs = (req: BodySource, type: string): Promise<unknown> =>
  (type.includes('json') ? req.json() : req.text()).catch(malformed());

function formToObject(form: RequestFormData): Record<string, unknown> {
  // No prototype: a field named __proto__ is just a field.
  const out: Record<string, unknown> = Object.create(null);

  for (const [k, v] of form) out[k] = v;

  return out;
}
