// The upstream the http-client tests call: a local Bun.serve with routes for each behavior,
// counting hits per path and recording what arrived.

export interface Seen {
  method: string;
  path: string;
  query: string;
  headers: Headers;
  body: string;
}

export const seen: Seen[] = [];
export const hits = new Map<string, number>();
/** Paths whose request the client aborted (the server saw its signal abort). */
export const aborted = new Set<string>();

const hit = (path: string) => {
  const n = (hits.get(path) ?? 0) + 1;

  hits.set(path, n);

  return n;
};

export function resetServer(): void {
  seen.length = 0;
  hits.clear();
  aborted.clear();
}

export const server = Bun.serve({
  port: 0,
  idleTimeout: 30,
  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname;
    const n = hit(path);

    req.signal.addEventListener('abort', () => aborted.add(path), { once: true });
    seen.push({
      method: req.method,
      path,
      query: url.search,
      headers: req.headers,
      body: await req.text(),
    });

    switch (path) {
      case '/user':
        return Response.json({ id: 1, name: 'Ada' });
      case '/echo':
        return Response.json({
          method: req.method,
          query: url.search,
          body: seen.at(-1)!.body,
          contentType: req.headers.get('content-type'),
          traceparent: req.headers.get('traceparent'),
          auth: req.headers.get('authorization'),
          tenant: req.headers.get('x-tenant'),
        });
      case '/text':
        return new Response('plain words', { headers: { 'content-type': 'text/plain' } });
      case '/empty':
        return new Response(null, { status: 204 });
      case '/bad-json':
        return new Response('{nope', { headers: { 'content-type': 'application/json' } });
      case '/bad-json-500':
        return new Response('<html>upstream exploded</html>', {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      case '/body-echo':
        // The body as it arrived, for retried bodies.
        return n < Number(url.searchParams.get('ok') ?? 2)
          ? new Response(seen.at(-1)!.body, { status: 503 })
          : new Response(seen.at(-1)!.body);
      case '/missing':
        return Response.json({ error: 'not_found' }, { status: 404 });
      case '/slow':
        await Bun.sleep(Number(url.searchParams.get('ms') ?? 1000));

        return Response.json({ slow: true });
      case '/flaky':
        // Fails until the `ok`th hit.
        return n < Number(url.searchParams.get('ok') ?? 3)
          ? Response.json({ error: 'busy' }, { status: 503 })
          : Response.json({ hits: n });
      case '/limited':
        return n === 1
          ? new Response('slow down', {
              status: 429,
              headers: { 'retry-after': url.searchParams.get('after') ?? '1' },
            })
          : Response.json({ hits: n });
      case '/drip':
        // Headers at once, then the body slowly.
        return new Response(
          new ReadableStream({
            async pull(c) {
              await Bun.sleep(100);
              c.enqueue(new TextEncoder().encode('.'));
            },
          }),
          { headers: { 'content-type': 'text/plain' } },
        );
      case '/always-503':
        return new Response('down', { status: 503 });
      default:
        return new Response('no route', { status: 404 });
    }
  },
});

export const base = `http://127.0.0.1:${server.port}`;

/** Polls until `check` holds; fails after `timeout` ms instead of racing a fixed wait. */
export async function waitFor(check: () => boolean, what: string, timeout = 2000): Promise<void> {
  const deadline = performance.now() + timeout;

  while (!check()) {
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${what}`);

    await Bun.sleep(5);
  }
}

/** A port nothing listens on: a connection there is refused. */
export async function closedPort(): Promise<number> {
  const s = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = s.port!;

  await s.stop(true);

  return port;
}

/** The rejection of `promise`, failing the test if it resolves. */
export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }

  throw new Error('expected a rejection');
}
