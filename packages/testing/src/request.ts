/** Anything that answers a Request in-process: an app from `Bunavel.create()` or `compile()`. */
export interface RequestHandler {
  handle(request: Request): Promise<Response>;
}

/** A buffered response: the body is read once, as text and (for JSON) parsed. */
export interface TestResponse {
  status: number;
  ok: boolean;
  headers: Headers;
  /** The body as text. */
  text: string;
  /** The parsed body for JSON content types, else the text ('' for none). */
  body: unknown;
  /** The original Response (its body is already consumed). */
  response: Response;
}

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

function show(value: unknown): string {
  if (value instanceof RegExp) return String(value);
  return typeof value === 'string'
    ? JSON.stringify(value)
    : (JSON.stringify(value) ?? String(value));
}

function preview(text: string): string {
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

/** A supertest-style agent over `app.handle()`: no port, no server. */
export interface RequestAgent {
  get(path: string): TestRequest;
  post(path: string): TestRequest;
  put(path: string): TestRequest;
  patch(path: string): TestRequest;
  delete(path: string): TestRequest;
  head(path: string): TestRequest;
  options(path: string): TestRequest;
}

/**
 * Send requests through the app in-process (`app.handle()`), supertest-style:
 *
 *   await request(app).get('/users/1').set('authorization', 'Bearer t').expect(200);
 *   const user = await request(app).post('/users').send({ name: 'Ada' }).expect(201).json<User>();
 *
 * The body is buffered: for streams (SSE) use `app.handle()` and read the body yourself.
 */
export function request(app: RequestHandler): RequestAgent {
  const make = (method: string) => (path: string) => new TestRequest(app, method, path);
  return {
    get: make('GET'),
    post: make('POST'),
    put: make('PUT'),
    patch: make('PATCH'),
    delete: make('DELETE'),
    head: make('HEAD'),
    options: make('OPTIONS'),
  };
}
