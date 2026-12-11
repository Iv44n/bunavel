import type { Application } from 'bunavel';
import type { SessionRecord, SessionStore } from 'bunavel/session';

export const SECRET_A = 'a'.repeat(32);
export const SECRET_B = 'b'.repeat(32);

/** A browser's cookie jar for app.handle(): sends what earlier responses set. */
export class Browser {
  readonly jar = new Map<string, string>();
  last: Response | undefined;

  constructor(private readonly app: Application) {}

  async fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');

    if (cookie) headers.set('cookie', cookie);

    const res = await this.app.handle(path, { ...init, headers });

    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const eq = pair!.indexOf('=');
      const name = pair!.slice(0, eq);
      const value = pair!.slice(eq + 1);

      if (value === '' || /max-age=0/i.test(line) || /expires=thu, 01 jan 1970/i.test(line))
        this.jar.delete(name);
      else this.jar.set(name, value);
    }

    this.last = res;

    return res;
  }

  async json<T = unknown>(path: string, init?: RequestInit): Promise<T> {
    return (await (await this.fetch(path, init)).json()) as T;
  }
}

/** A store that counts its calls, around another one. */
export class CountingStore implements SessionStore {
  calls = { get: 0, create: 0, update: 0, touch: 0, destroy: 0 };
  constructor(readonly inner: SessionStore) {}
  get(id: string) {
    this.calls.get++;

    return this.inner.get(id);
  }
  create(id: string, record: SessionRecord, ttl: number) {
    this.calls.create++;

    return this.inner.create(id, record, ttl);
  }
  update(id: string, record: SessionRecord, ttl: number) {
    this.calls.update++;

    return this.inner.update(id, record, ttl);
  }
  touch(id: string, lastSeen: number, ttl: number) {
    this.calls.touch++;

    return this.inner.touch(id, lastSeen, ttl);
  }
  destroy(id: string) {
    this.calls.destroy++;

    return this.inner.destroy(id);
  }
  /** Writes of any kind. */
  get writes(): number {
    return this.calls.create + this.calls.update;
  }
  reset() {
    this.calls = { get: 0, create: 0, update: 0, touch: 0, destroy: 0 };
  }
}
