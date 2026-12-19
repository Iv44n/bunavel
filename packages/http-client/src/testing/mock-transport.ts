import type { HttpTransport } from '../http-client.types';
import { describeRequest } from '../utils/describe-request';
import { mergeHeaders } from '../utils/merge-headers';
import type {
  MockReply,
  MockResponseInit,
  MockRouteOptions,
  MockUrl,
} from './interfaces/mock-route.interface';

interface Route {
  method: string;
  url: MockUrl;
  reply: MockReply;
  left: number;
}

/**
 * A fake network for HttpClient tests: routes answer requests in-process, and every request
 * sent is recorded. Routes are tried in the order added; a request no route answers fails
 * as a network error naming it.
 *
 *   const mock = new MockTransport()
 *     .on('GET', '/users/1', { json: { id: 1 } })
 *     .on('POST', '/charges', { status: 503 }, { times: 1 });
 *
 *   HttpClientModule.forRoot({ baseUrl: 'https://api.test', transport: mock.transport });
 *   // or: Test.createTestingModule(...).overrideProvider(HttpClient).useValue(new HttpClient({ transport: mock.transport }))
 *
 *   expect(mock.requests[0]!.headers.get('authorization')).toBe('Bearer t');
 */
export class MockTransport {
  /** Every request sent, in order, as a Request (its body unread). */
  readonly requests: Request[] = [];
  private routes: Route[] = [];

  /** Pass this as a client's `transport`. */
  readonly transport: HttpTransport = (url, init) => this.handle(url, init);

  /** Answers `method` requests (`'*'` for any) to `url` with `reply`. */
  on(method: string, url: MockUrl, reply: MockReply, options: MockRouteOptions = {}): this {
    const left = options.times ?? Number.POSITIVE_INFINITY;

    if (!(left > 0)) throw new RangeError('MockTransport: times must be > 0');

    this.routes.push({ method: method.toUpperCase(), url, reply, left });

    return this;
  }

  get(url: MockUrl, reply: MockReply, options?: MockRouteOptions): this {
    return this.on('GET', url, reply, options);
  }

  post(url: MockUrl, reply: MockReply, options?: MockRouteOptions): this {
    return this.on('POST', url, reply, options);
  }

  put(url: MockUrl, reply: MockReply, options?: MockRouteOptions): this {
    return this.on('PUT', url, reply, options);
  }

  patch(url: MockUrl, reply: MockReply, options?: MockRouteOptions): this {
    return this.on('PATCH', url, reply, options);
  }

  delete(url: MockUrl, reply: MockReply, options?: MockRouteOptions): this {
    return this.on('DELETE', url, reply, options);
  }

  /** Routes with a `times` not used up: what a test expected but never got. */
  pending(): { method: string; url: MockUrl; left: number }[] {
    return this.routes
      .filter((r) => r.left > 0 && Number.isFinite(r.left))
      .map(({ method, url, left }) => ({ method, url, left }));
  }

  /** Forgets the routes and the recorded requests. */
  reset(): void {
    this.routes = [];
    this.requests.length = 0;
  }

  private async handle(url: string, init: BunFetchRequestInit): Promise<Response> {
    const request = new Request(url, init);

    this.requests.push(request.clone());
    init.signal?.throwIfAborted();

    const route = this.routes.find(
      (r) => r.left > 0 && (r.method === '*' || r.method === request.method) && matches(r.url, url),
    );

    if (!route)
      throw new Error(`MockTransport: no route for ${describeRequest(request.method, url)}`);

    route.left--;
    const reply = typeof route.reply === 'function' ? await route.reply(request) : route.reply;

    // A Response a route keeps answers every request: each gets a copy, its body unread.
    if (reply instanceof Response) return reply.clone();

    if (reply.delay) await wait(reply.delay, init.signal ?? undefined);

    return toResponse(reply);
  }
}

function matches(pattern: MockUrl, href: string): boolean {
  if (pattern instanceof RegExp) return pattern.test(href);

  const url = new URL(href);

  if (pattern.startsWith('/')) return url.pathname === pattern;

  const want = new URL(pattern);

  return want.origin === url.origin && want.pathname === url.pathname;
}

function toResponse(init: MockResponseInit): Response {
  const options = {
    status: init.status ?? 200,
    statusText: init.statusText,
    headers: mergeHeaders(undefined, init.headers),
  };

  return init.json === undefined
    ? new Response(init.body ?? null, options)
    : Response.json(init.json, options);
}

function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
