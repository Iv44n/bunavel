// Hono's HTTP features with its built-in and official middleware, one BENCH_GROUP per process.
import { Hono } from 'hono';
import { compress } from 'hono/compress';
import { getSignedCookie, setSignedCookie } from 'hono/cookie';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { secureHeaders } from 'hono/secure-headers';
import { streamSSE } from 'hono/streaming';
import {
  BIG,
  GROUP,
  HELMET_CSP,
  ORIGIN,
  PORT,
  SECRET,
  countingExporter,
  exported,
  needs,
  user,
} from './shared';

const app = new Hono();

app.get('/health', (c) => c.text('ok'));

// Middleware first: Hono runs handlers in registration order.
if (needs('tracing', 'all')) {
  const { httpInstrumentationMiddleware } = await import('@hono/otel');
  const { BasicTracerProvider, BatchSpanProcessor } = await import('@opentelemetry/sdk-trace-base');
  const tracerProvider = new BasicTracerProvider({
    spanProcessors: [new BatchSpanProcessor(countingExporter)],
  });

  app.use(httpInstrumentationMiddleware({ tracerProvider, serviceName: 'bench' }));
}

if (needs('logger', 'all')) {
  const sink = Bun.file('/dev/null').writer();

  app.use(logger((line) => void sink.write(`${line}\n`)));
}

if (needs('compress', 'all')) app.use(compress());

if (needs('cors', 'all')) app.use(cors({ origin: [ORIGIN], credentials: true }));

if (needs('helmet', 'all')) app.use(secureHeaders({ contentSecurityPolicy: HELMET_CSP }));

const api = GROUP === 'prefix' ? app.basePath('/api') : app;

api
  .get('/data', (c) => c.json(BIG))
  .get('/users/:id', (c) => c.json(user(c.req.param('id'))))
  .get('/cors', (c) => c.json({ ok: true }))
  .post('/cors', (c) => c.json({ ok: true }))
  .get('/debug/spans', (c) => c.text(String(exported.spans)));

if (needs('signed')) {
  app.get('/signed/issue', async (c) => {
    await setSignedCookie(c, 'sid', 'abc123', SECRET, {
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    });

    return c.json({});
  });
  app.get('/signed', async (c) => {
    const sid = await getSignedCookie(c, SECRET, 'sid');

    await setSignedCookie(c, 'seen', '1', SECRET, { path: '/', httpOnly: true, sameSite: 'Lax' });

    return c.json({ sid: sid || null });
  });
}

if (needs('sse'))
  app.get('/sse', (c) =>
    streamSSE(c, async (stream) => {
      for (let i = 0; i < 10; i++) await stream.writeSSE({ data: JSON.stringify({ i }) });
    }),
  );

if (needs('upload'))
  app.post('/upload', async (c) => {
    const body = await c.req.parseBody();
    const file = body.file;

    if (!(file instanceof File) || typeof body.name !== 'string')
      return c.json({ message: 'file and name are required' }, 400);

    return c.json({ name: body.name, size: file.size }, 201);
  });

Bun.serve({ port: PORT, fetch: app.fetch });
