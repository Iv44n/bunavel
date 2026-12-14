import type { RequestContext } from '@bunavel/http';
import type { SessionData } from './interfaces/module-options.interface';
import type { SessionRecord } from './interfaces/store.interface';
import { liveIds, type SessionCookie, type SessionManager } from './session-manager';
import { newSessionId } from './utils/session-id';

type Data = Record<string, unknown>;
type Key<T> = Extract<keyof T, string>;

/**
 * One request's session. Nothing is read until a method needs the data (then once per
 * request), and it is written once, when the response goes out, only if something changed
 * (or `rolling`/`touch()` asked for it). Data methods are async because the first one loads.
 *
 *   const s = session(ctx);
 *   await s.set('cart', [...((await s.get('cart')) ?? []), item]);
 *   await s.regenerate(); // on login: a new id, so a planted one is worthless
 */
export class SessionHandle<T extends object = SessionData> {
  #cookie: SessionCookie | undefined;
  #record: SessionRecord | undefined;
  #loading: Promise<SessionRecord> | undefined;
  /** The id this session is stored under; undefined until it is written. */
  #id: string | undefined;
  #dirty = false;
  #touch = false;
  #destroyed = false;
  /** A write found the session gone: leave the cookie alone (see #write). */
  #keepCookie = false;
  /** Whether `#id` names a session the store holds (assumed for a cookie, until loaded). */
  #stored: boolean;

  /** @internal */
  constructor(
    private readonly manager: SessionManager,
    private readonly ctx: RequestContext,
  ) {
    this.#cookie = manager.readCookie(ctx);
    this.#id = this.#cookie?.id;
    this.#stored = this.#cookie !== undefined;
    liveIds.set(ctx, () => (this.#destroyed ? null : (this.#id ?? null)));
  }

  /** The session id: undefined for a session not written yet. Never send it anywhere. */
  get id(): string | undefined {
    return this.#destroyed ? undefined : this.#id;
  }

  /** Whether the request came without a session (or its session had expired). */
  async isNew(): Promise<boolean> {
    await this.#load();

    return !this.#stored;
  }

  async get<K extends Key<T>>(key: K): Promise<T[K] | undefined> {
    return (await this.#load()).data[key] as T[K] | undefined;
  }

  async has(key: Key<T>): Promise<boolean> {
    return Object.hasOwn((await this.#load()).data, key);
  }

  /** A copy of the whole data. */
  async all(): Promise<Partial<T>> {
    return structuredClone((await this.#load()).data) as Partial<T>;
  }

  async set<K extends Key<T>>(key: K, value: T[K]): Promise<void> {
    (await this.#load()).data[key] = value;
    this.#changed();
  }

  /** Sets several keys at once. */
  async assign(values: Partial<T>): Promise<void> {
    Object.assign((await this.#load()).data, values);
    this.#changed();
  }

  async delete(key: Key<T>): Promise<void> {
    const data = (await this.#load()).data;

    if (!Object.hasOwn(data, key)) return;

    delete data[key];
    this.#changed();
  }

  /** Removes every key (and flash message), keeping the id. */
  async clear(): Promise<void> {
    const record = await this.#load();

    record.data = {};
    delete record.flash;
    this.#changed();
  }

  /** Queues a message for the next request that reads `flashes()` (after a redirect). */
  async flash(type: string, message: unknown): Promise<void> {
    const record = await this.#load();

    ((record.flash ??= {})[type] ??= []).push(message);
    this.#changed();
  }

  /** Flash messages of one type (or all, by type), removed as they are read. */
  async flashes(type: string): Promise<unknown[]>;
  async flashes(): Promise<Record<string, unknown[]>>;
  async flashes(type?: string): Promise<unknown[] | Record<string, unknown[]>> {
    const record = await this.#load();
    const flash = record.flash;

    if (type === undefined) {
      if (flash === undefined) return {};

      delete record.flash;
      this.#changed();

      return flash;
    }

    const list = flash?.[type];

    if (list === undefined) return [];

    delete flash![type];

    if (Object.keys(flash!).length === 0) delete record.flash;

    this.#changed();

    return list;
  }

  /**
   * A new id for this session, the old one destroyed: call it on login (and on any privilege
   * change), so an id an attacker planted before login is worthless after it (session
   * fixation). The data is kept unless `{ keepData: false }`; the absolute timeout restarts.
   */
  async regenerate(options: { keepData?: boolean } = {}): Promise<void> {
    const record = await this.#load();

    if (this.#id !== undefined && this.#stored) await this.manager.destroy(this.#id);

    const now = Date.now();
    const keep = options.keepData !== false;

    this.#record = {
      data: keep ? record.data : {},
      ...(keep && record.flash !== undefined ? { flash: record.flash } : {}),
      createdAt: now,
      lastSeen: now,
    };
    // Later reads and writes in this request go to the new record, not the replaced one.
    this.#loading = Promise.resolve(this.#record);
    this.#id = newSessionId();
    this.#stored = false;
    this.#destroyed = false;
    this.#dirty = true;
  }

  /** Ends the session: the store entry is removed now and the cookie cleared on the response. */
  async destroy(): Promise<void> {
    if (this.#id !== undefined && this.#stored) await this.manager.destroy(this.#id);

    const now = Date.now();

    this.#record = { data: {}, createdAt: now, lastSeen: now };
    this.#loading = Promise.resolve(this.#record);
    this.#id = undefined;
    this.#stored = false;
    this.#destroyed = true;
    this.#dirty = false;
    // An explicit destroy clears the cookie, whatever an earlier dropped write decided.
    this.#keepCookie = false;
  }

  /** Extends the session's expiry (and re-sends its cookie) on this response, unchanged. */
  touch(): void {
    this.#touch = true;
  }

  /**
   * Writes the session now instead of at the end of the response (before a redirect, say).
   * After `destroy()` with nothing written since, there is nothing to save.
   */
  async save(): Promise<void> {
    if (this.#destroyed && !this.#dirty) return;

    await this.#load();
    this.#destroyed = false;
    await this.#write(this.#stored ? 'update' : 'create');
    this.#dirty = false;
  }

  /** At the end of the response: writes what changed, or touches, or re-signs. @internal */
  async commit(): Promise<void> {
    const o = this.manager.options;

    if (this.#destroyed && !this.#dirty) {
      if (this.#cookie !== undefined && !this.#keepCookie) this.manager.clearCookie(this.ctx);

      return;
    }

    // Written to after destroy(): a new session.
    this.#destroyed = false;

    if (this.#record === undefined) {
      // Never read: no store hit, unless a write is due anyway.
      if (this.#cookie === undefined) {
        // saveUninitialized: a new visitor gets a session without a store read.
        if (o.saveUninitialized) {
          await this.#load();
          await this.#write('create');
        }

        return;
      }

      if (!o.rolling && !this.#touch) return;

      await this.#load();

      if (this.#stored) return this.#touchStored();

      this.manager.clearCookie(this.ctx);

      return;
    }

    if (this.#dirty) return this.#write(this.#stored ? 'update' : 'create');

    if (!this.#stored) {
      if (o.saveUninitialized) return this.#write('create');

      // An expired or invalid cookie: drop it.
      if (this.#cookie !== undefined) this.manager.clearCookie(this.ctx);

      return;
    }

    if (o.rolling || this.#touch || this.#idleTouchDue()) return this.#touchStored();

    if (this.#cookie?.stale) this.manager.resign(this.ctx, this.#cookie, this.#record);
  }

  /** Something changed: written at the end of the response, under an id known from now on. */
  #changed(): void {
    this.#dirty = true;

    if (this.#id === undefined) this.#id = newSessionId();
  }

  #touchStored(): Promise<void> {
    return this.#write('touch');
  }

  /**
   * Writes the session. An update or touch of a session that no longer exists (a logout or a
   * regenerate finished meanwhile in another request) writes nothing, and leaves the cookie
   * as it is: a stale request never brings a destroyed session back.
   */
  async #write(mode: 'create' | 'update' | 'touch'): Promise<void> {
    const record = this.#record!;

    if (this.#id === undefined) this.#id = newSessionId();

    const id = this.#id;
    // A touch re-sends the cookie too, so its Max-Age follows the extended session.
    const setCookie = mode !== 'update' || id !== this.#cookie?.id || this.#cookie.stale;
    const ok = await this.manager.write(this.ctx, id, record, mode, setCookie);

    if (!ok) {
      this.#stored = false;
      this.#id = undefined;
      this.#destroyed = true;
      this.#dirty = false;
      // The cookie is left alone: a concurrent login may just have set a new one. A cookie
      // that really names nothing is cleared by the next request that loads it.
      this.#keepCookie = true;

      return;
    }

    this.#stored = true;

    if (setCookie) this.#cookie = { id, sealed: undefined, stale: false };
  }

  /** With an idle timeout, an unchanged session is touched once a tenth of it has passed. */
  #idleTouchDue(): boolean {
    const idle = this.manager.options.idleTimeout;

    return idle !== undefined && Date.now() - this.#record!.lastSeen > idle / 10;
  }

  #load(): Promise<SessionRecord> {
    return (this.#loading ??= this.#read());
  }

  async #read(): Promise<SessionRecord> {
    const cookie = this.#cookie;
    const found = cookie === undefined ? undefined : await this.manager.load(cookie);

    if (found === undefined) {
      // No session, or expired, destroyed elsewhere, tampered with: a new one, under a new id.
      this.#stored = false;

      if (this.#id === cookie?.id) this.#id = undefined;
    }

    const now = Date.now();

    this.#record = found ?? { data: {}, createdAt: now, lastSeen: now };

    return this.#record;
  }
}

/** Each request's session handle, created on first use. @internal */
export const handles = new WeakMap<object, SessionHandle<Data>>();
/** The manager of each request the middleware saw. @internal */
export const managers = new WeakMap<object, SessionManager>();

/**
 * The request's session (needs SessionModule). Creating it reads only the cookie; the store
 * is hit when a method first needs the data.
 */
export function session<T extends object = SessionData>(ctx: RequestContext): SessionHandle<T> {
  let handle = handles.get(ctx);

  if (handle !== undefined) return handle as unknown as SessionHandle<T>;

  const manager = managers.get(ctx);

  if (manager === undefined)
    throw new Error(
      'session(): no session for this request; import SessionModule.forRoot() in the app',
    );

  handle = new SessionHandle<Data>(manager, ctx);
  handles.set(ctx, handle);

  return handle as unknown as SessionHandle<T>;
}
