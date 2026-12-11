import type { RequestHandler } from '../interfaces/request-handler.interface';
import type { TestResponse } from '../interfaces/test-response.interface';
import { preview } from '../utils/preview';
import { show } from '../utils/show';

type Check = (res: TestResponse, label: string) => string | undefined;

/**
 * One request, built fluently and sent on `await` (or `.json()` / `.text()`). Expectations
 * are checked in order once the response is in; the first failure rejects with an error whose
 * stack points at the `.expect()` call.
 */
export class TestRequest implements PromiseLike<TestResponse> {
  private readonly headers = new Headers();
  private readonly url: URL;
  private body: NonNullable<RequestInit['body']> | undefined;
  private readonly checks: Array<{ check: Check; error: Error }> = [];
  private sent: Promise<TestResponse> | undefined;

  constructor(
    private readonly app: RequestHandler,
    private readonly method: string,
    path: string,
  ) {
    this.url = new URL(path, 'http://localhost');
  }

  /** Set a header, or several: `.set('authorization', 'Bearer x')`, `.set({ ... })`. */
  set(name: string, value: string): this;
  set(headers: Record<string, string>): this;
  set(nameOrHeaders: string | Record<string, string>, value?: string): this {
    this.assertNotSent('set');

    if (typeof nameOrHeaders === 'string') this.headers.set(nameOrHeaders, value ?? '');
    else for (const [k, v] of Object.entries(nameOrHeaders)) this.headers.set(k, v);

    return this;
  }

  /** Add query parameters (kept alongside any already in the path). */
  query(params: Record<string, string | number | boolean>): this {
    this.assertNotSent('query');

    for (const [k, v] of Object.entries(params)) this.url.searchParams.append(k, String(v));

    return this;
  }

  /**
   * The request body. Plain objects and arrays are sent as JSON (with `content-type:
   * application/json` unless set); strings, FormData, URLSearchParams, Blobs and buffers as is.
   * `undefined` sends no body.
   */
  send(body: unknown): this {
    this.assertNotSent('send');

    if (body === undefined) {
      this.body = undefined;
    } else if (
      typeof body === 'string' ||
      body instanceof FormData ||
      body instanceof URLSearchParams ||
      body instanceof Blob ||
      body instanceof ArrayBuffer ||
      ArrayBuffer.isView(body) ||
      body instanceof ReadableStream
    ) {
      this.body = body as NonNullable<RequestInit['body']>;
    } else {
      this.body = JSON.stringify(body);

      if (!this.headers.has('content-type')) this.headers.set('content-type', 'application/json');
    }

    return this;
  }

  /**
   * Expect a status, optionally with a body: deep-equal to the parsed body, or the exact text
   * for a string. An `undefined` body means no body check.
   */
  expect(status: number, body?: unknown): this;
  /**
   * Expect a header to equal a string or match a RegExp. Repeated headers are compared as
   * `Headers.get()` joins them (`a, b`), except `set-cookie`: it passes if any one cookie matches.
   */
  expect(header: string, value: string | RegExp): this;
  /** Run your own assertions on the response (throw to fail). */
  expect(check: (res: TestResponse) => void): this;
  expect(a: number | string | ((res: TestResponse) => void), b?: unknown): this {
    this.assertNotSent('expect');
    // Created now, without this frame, so a failure's stack starts at the test's .expect() line.
    const error = new Error('expectation failed');

    Error.captureStackTrace(error, TestRequest.prototype.expect);
    let check: Check;

    if (typeof a === 'number') {
      const hasBody = b !== undefined;

      check = (res, label) => {
        if (res.status !== a)
          return `${label}: expected status ${a}, got ${res.status}\n${preview(res.text)}`;

        if (!hasBody) return undefined;

        const actual = typeof b === 'string' ? res.text : res.body;

        if (!Bun.deepEquals(actual, b))
          return `${label}: expected body ${show(b)}, got ${show(actual)}`;

        return undefined;
      };
    } else if (typeof a === 'string') {
      const matches = (v: string) => (b instanceof RegExp ? b.test(v) : v === String(b));

      check = (res, label) => {
        if (a.toLowerCase() === 'set-cookie') {
          const cookies = res.headers.getSetCookie();

          return cookies.some(matches)
            ? undefined
            : `${label}: expected a set-cookie ${show(b)}, got ${show(cookies)}`;
        }

        const actual = res.headers.get(a);

        return actual !== null && matches(actual)
          ? undefined
          : `${label}: expected header ${a} ${show(b)}, got ${show(actual)}`;
      };
    } else {
      check = (res) => {
        a(res);

        return undefined;
      };
    }

    this.checks.push({ check, error });

    return this;
  }

  /** Send, check expectations, and return the parsed JSON body. */
  async json<T = unknown>(): Promise<T> {
    const res = await this;

    if (res.text === '') {
      throw new Error(
        `${this.label()}: expected a JSON body, got an empty one (status ${res.status})`,
      );
    }

    try {
      return JSON.parse(res.text) as T;
    } catch {
      throw new Error(`${this.label()}: expected a JSON body, got ${preview(res.text)}`);
    }
  }

  /** Send, check expectations, and return the body text. */
  async text(): Promise<string> {
    return (await this).text;
  }

  // Thenable on purpose, like supertest: `await request(app).get('/').expect(200)` sends it.
  // oxlint-disable-next-line unicorn/no-thenable
  then<R1 = TestResponse, R2 = never>(
    onfulfilled?: ((value: TestResponse) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): Promise<R1 | R2> {
    return (this.sent ??= this.run()).then(onfulfilled, onrejected);
  }

  private async run(): Promise<TestResponse> {
    const response = await this.app.handle(
      new Request(this.url.href, { method: this.method, headers: this.headers, body: this.body }),
    );
    const text = await response.text();
    const type = response.headers.get('content-type') ?? '';
    let body: unknown = text;

    if (text !== '' && /[/+]json\b/.test(type)) {
      try {
        body = JSON.parse(text);
      } catch {
        // Not valid JSON after all: leave the text.
      }
    }

    const res: TestResponse = {
      status: response.status,
      ok: response.ok,
      headers: response.headers,
      text,
      body,
      response,
    };
    const label = this.label();

    for (const { check, error } of this.checks) {
      const message = check(res, label);

      if (message !== undefined) {
        error.message = message;
        throw error;
      }
    }

    return res;
  }

  private label(): string {
    return `${this.method} ${this.url.pathname}${this.url.search}`;
  }

  private assertNotSent(method: string): void {
    if (this.sent) {
      throw new Error(
        `${this.label()}: .${method}() was called after the request was sent (awaited). Chain it before awaiting`,
      );
    }
  }
}
