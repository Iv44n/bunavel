// The app the tracing.capture tests run: routes that read their body, fail, set cookies and
// stream, and start() exporting to memory.
import { Bunavel, Controller, Get, Module, Post, type Ctx } from 'bunavel';
import {
  InMemorySpanExporter,
  Telemetry,
  TelemetryModule,
  type SpanData,
  type TracingOptions,
} from 'bunavel/telemetry';
import { listenLocal } from './listen';

/** What handlers read from their requests, in order. */
export const seen: unknown[] = [];

@Controller()
class C {
  @Post('/echo')
  async echo(ctx: Ctx) {
    seen.push(await ctx.readBody());

    return { ok: true };
  }

  @Post('/boom')
  async boom(ctx: Ctx) {
    seen.push(await ctx.readBody());
    throw new Error('exploded');
  }

  @Get('/fast')
  fast() {
    return 'fast';
  }

  @Get('/cookie')
  cookie() {
    const headers = new Headers({ 'content-type': 'application/json', 'x-trace-hint': 'abc' });

    headers.append('set-cookie', 'sid=abc123; HttpOnly');
    headers.append('set-cookie', 'theme=dark');

    return new Response('{"a":1}', { headers });
  }

  @Get('/stream')
  stream() {
    let i = 0;

    return new Response(
      new ReadableStream({
        pull(controller) {
          if (i++ < 3) controller.enqueue(new TextEncoder().encode(`chunk${i};`));
          else controller.close();
        },
      }),
      { headers: { 'content-type': 'text/plain' } },
    );
  }
}

@Module({ controllers: [C] })
export class M {}

export const opened: Array<{ close(): Promise<void> }> = [];

export async function cleanup(): Promise<void> {
  for (const app of opened.splice(0)) await app.close();

  seen.length = 0;
}

export async function start(capture: TracingOptions['capture']) {
  const exporter = new InMemorySpanExporter();

  @Module({ imports: [TelemetryModule.forRoot({ tracing: { exporter, capture } }), M] })
  class App {}
  const app = await Bunavel.create(App);

  opened.push(app);
  const server = await listenLocal(app);
  const base = `http://127.0.0.1:${server.port}`;

  const spans = async (): Promise<SpanData[]> => {
    await app.get(Telemetry).forceFlush();

    return exporter.spans;
  };

  // An async onResponse hook ends its span later: looked for again for a moment.
  const span = async (name: string, withinMs = 1500): Promise<SpanData> => {
    const deadline = performance.now() + withinMs;

    for (;;) {
      const found = (await spans()).find((s) => s.name === name);

      if (found) return found;

      if (performance.now() > deadline) throw new Error(`no span ${name}`);

      await Bun.sleep(10);
    }
  };

  return { app, base, spans, span };
}

/** The captured header attribute names of a span. */
export function captured(s: SpanData): string[] {
  return Object.keys(s.attributes).filter(
    (k) => k.startsWith('http.request.header.') || k.startsWith('http.response.header.'),
  );
}

/** The prototype of requests Bun.serve hands routes: a subclass of Request with its own clone(). */
const serverRequestProto = await (async () => {
  let proto: { clone: () => Request } | undefined;
  const probe = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    routes: {
      '/': (req) => {
        proto = Object.getPrototypeOf(req) as { clone: () => Request };

        return new Response('');
      },
    },
  });

  await (await fetch(`http://127.0.0.1:${probe.port}/`)).text();
  await probe.stop(true);

  return proto!;
})();

/** Counts clone() calls on server requests while `fn` runs. */
export async function countClones(fn: () => Promise<void>): Promise<number> {
  const original = serverRequestProto.clone;
  let n = 0;

  serverRequestProto.clone = function (this: Request) {
    n++;

    return original.call(this);
  };

  try {
    await fn();
  } finally {
    serverRequestProto.clone = original;
  }

  return n;
}

export const json = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});
