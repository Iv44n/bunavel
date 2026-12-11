import { inject, Injectable } from '@bunavel/core';
import { SignedCookies, type RequestContext } from '@bunavel/http';
import type { CookieStoreMarker, SessionRecord, SessionStore } from './interfaces/store.interface';
import { SESSION_OPTIONS } from './session.constants';
import { CookieCodec, isCookieStore } from './stores/cookie.store';
import { MemorySessionStore } from './stores/memory.store';
import { isSessionId } from './utils/session-id';
import { validate } from './utils/validate';

/** A session cookie that verified: its id, and the sealed record for the cookie store. */
export interface SessionCookie {
  id: string;
  sealed: string | undefined;
  /** Signed with an older secret: re-signed when the session is next read. */
  stale: boolean;
}

type Cookies = Pick<RequestContext, 'cookies'>;

/**
 * The app's session machinery, shared by every request: the store, the signed cookie, expiry
 * and schema checks. Requests use it through `session(ctx)`; inject it for the CSRF binding
 * (`csrfSessionId`) or to read a session from a raw request (`read()`, on a WebSocket upgrade).
 */
@Injectable()
export class SessionManager {
  readonly options = inject(SESSION_OPTIONS);
  /** The server-side store, or undefined with the cookie store. */
  readonly store: SessionStore | undefined;
  /** Set with the cookie store. @internal */
  readonly cookieStore: { codec: CookieCodec; maxSize: number } | undefined;
  private readonly jar: SignedCookies;
  /** Ids this process destroyed lately, for csrfSessionId (bounded). */
  private readonly dead = new Set<string>();

  constructor() {
    const built = this.build();

    if (isCookieStore(built))
      this.cookieStore = { codec: new CookieCodec(this.options.secrets), maxSize: built.maxSize };
    else this.store = built;

    const c = this.options.cookie;

    this.jar = new SignedCookies({
      keys: this.options.secrets,
      defaults: {
        path: c.path,
        domain: c.domain,
        sameSite: c.sameSite,
        secure: c.secure,
        httpOnly: c.httpOnly,
        partitioned: c.partitioned,
      },
    });
  }

  private build(): SessionStore | CookieStoreMarker {
    const s = this.options.store;

    if (s === undefined) return new MemorySessionStore();

    if (isCookieStore(s)) return s;

    if ('create' in s && typeof s.create === 'function' && !('get' in s))
      return s.create((token) => inject(token, { optional: true }) ?? undefined);

    return s as SessionStore;
  }

  async onModuleInit(): Promise<void> {
    await this.store?.init?.();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.store?.close?.();
  }

  /** The request's session cookie, if one verifies (no store hit). */
  readCookie(source: Cookies): SessionCookie | undefined {
    const v = this.jar.read(source, this.options.cookie.name);

    if (v === null) return undefined;

    let id = v.value;
    let sealed: string | undefined;

    if (this.cookieStore) {
      const dot = id.indexOf('.');

      if (dot === -1) return undefined;

      sealed = id.slice(dot + 1);
      id = id.slice(0, dot);
    }

    return isSessionId(id) ? { id, sealed, stale: v.stale } : undefined;
  }

  /** The cookie's session, unless it is missing, expired or no longer fits the schema. */
  async load(cookie: SessionCookie): Promise<SessionRecord | undefined> {
    const record = this.cookieStore
      ? await this.cookieStore.codec.decrypt(cookie.id, cookie.sealed ?? '')
      : await this.store!.get(cookie.id);

    if (record === undefined) return undefined;

    const now = Date.now();
    let fresh = this.ttlLeft(record, now) > 0;

    if (fresh && this.options.schema) {
      const checked = await validate(this.options.schema, record.data);

      if (checked.ok) record.data = checked.value;
      else fresh = false;
    }

    if (fresh) return record;

    await this.store?.destroy(cookie.id);

    return undefined;
  }

  /** How long the session may live from `now`: ttl, idle and absolute timeouts. @internal */
  ttlLeft(record: SessionRecord, now: number): number {
    const o = this.options;
    let left = o.ttl - (now - record.lastSeen);

    if (o.idleTimeout !== undefined) left = Math.min(left, o.idleTimeout - (now - record.lastSeen));

    if (o.absoluteTimeout !== undefined)
      left = Math.min(left, o.absoluteTimeout - (now - record.createdAt));

    return left;
  }

  /**
   * Writes the session (store or cookie) and sets its cookie when `setCookie` says so:
   * `create` a new id, `update` an existing session's record, `touch` its expiry. False when
   * the session no longer exists (destroyed by another request meanwhile): nothing is written.
   * @internal
   */
  async write(
    ctx: Cookies,
    id: string,
    record: SessionRecord,
    mode: 'create' | 'update' | 'touch',
    setCookie: boolean,
  ): Promise<boolean> {
    const now = Date.now();

    record.lastSeen = now;

    if (mode !== 'touch' && this.options.schema) {
      const checked = await validate(this.options.schema, record.data);

      if (!checked.ok)
        throw new TypeError(`session data does not fit the schema: ${checked.message}`);

      record.data = checked.value;
    }

    const ttl = Math.max(1, this.ttlLeft(record, now));

    if (this.cookieStore) {
      const sealed = await this.cookieStore.codec.encrypt(id, record);
      const value = this.jar.sign(this.options.cookie.name, `${id}.${sealed}`);

      if (value.length > this.cookieStore.maxSize)
        throw new RangeError(
          `session: the session is ${value.length} bytes in its cookie, over the cookie store's maxSize (${this.cookieStore.maxSize}); keep less in it or use a server-side store`,
        );

      this.setCookie(ctx, `${id}.${sealed}`, ttl);

      return true;
    }

    const store = this.store!;

    if (mode === 'create') await store.create(id, record, ttl);
    else if (
      !(await (mode === 'update' ? store.update(id, record, ttl) : store.touch(id, now, ttl)))
    )
      return false;

    if (setCookie) this.setCookie(ctx, id, ttl);

    return true;
  }

  /** Destroys a stored session (nothing to do for the cookie store). @internal */
  async destroy(id: string): Promise<void> {
    this.dead.add(id);

    if (this.dead.size > 10_000) this.dead.delete(this.dead.values().next().value as string);

    await this.store?.destroy(id);
  }

  /** Re-sends a cookie as it is, signed with the current secret. @internal */
  resign(ctx: Cookies, cookie: SessionCookie, record: SessionRecord | undefined): void {
    const value = cookie.sealed === undefined ? cookie.id : `${cookie.id}.${cookie.sealed}`;
    const ttl = record ? this.ttlLeft(record, Date.now()) : this.options.ttl;

    this.setCookie(ctx, value, ttl);
  }

  /**
   * Clears the cookie with the same attributes it was set with (a browser keeps a cookie
   * whose Partitioned, Secure or SameSite attributes differ). @internal
   */
  clearCookie(ctx: Cookies): void {
    const c = this.options.cookie;

    ctx.cookies.set(c.name, '', {
      path: c.path,
      domain: c.domain,
      sameSite: c.sameSite,
      secure: c.secure,
      httpOnly: c.httpOnly,
      partitioned: c.partitioned,
      maxAge: 0,
      expires: new Date(0),
    });
  }

  private setCookie(ctx: Cookies, value: string, ttlMs: number): void {
    const max = this.options.cookie.maxAge;
    const maxAge = max === null ? undefined : Math.max(1, Math.min(max, Math.ceil(ttlMs / 1000)));

    this.jar.set(ctx, this.options.cookie.name, value, maxAge === undefined ? {} : { maxAge });
  }

  /**
   * The session id to bind CSRF tokens to, for packages/http's CSRF middleware:
   *
   *   app.useCsrf({ token: { sessionId: app.get(SessionManager).csrfSessionId } });
   *
   * The id of the session the request has loaded (after `regenerate()`, the new one), else
   * of a valid session cookie; undefined for a request without a session. An id this process
   * destroyed or replaced (logout, regenerate) counts as no session, so a token bound to it
   * dies with it; another instance's destroys are seen once the session is loaded.
   */
  readonly csrfSessionId = (ctx: RequestContext): string | undefined => {
    const live = liveIds.get(ctx);
    const id = live !== undefined ? (live() ?? undefined) : this.readCookie(ctx)?.id;

    return id === undefined || this.dead.has(id) ? undefined : id;
  };

  /**
   * The session of a raw request, read-only: on a WebSocket upgrade or message
   * (`client.request`), or anywhere without a request context. Undefined without a valid
   * session.
   */
  async read<T = Record<string, unknown>>(req: Request): Promise<Readonly<T> | undefined> {
    const cookies = new Bun.CookieMap(req.headers.get('cookie') ?? '');
    const cookie = this.readCookie({ cookies });

    if (cookie === undefined) return undefined;

    return (await this.load(cookie))?.data as Readonly<T> | undefined;
  }
}

/**
 * The live session id of each request that created a session handle, for csrfSessionId.
 * @internal
 */
export const liveIds = new WeakMap<object, () => string | null>();
