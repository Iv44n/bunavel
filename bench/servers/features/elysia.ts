// Elysia's HTTP features: built-ins, official plugins (@elysiajs/cors, @elysiajs/opentelemetry)
// and, where it has no official one, the common community plugin (elysia-helmet,
// @bogeychan/elysia-logger). One BENCH_GROUP per process.
import { Elysia, sse, t } from 'elysia';
import {
  BIG,
  GROUP,
  ORIGIN,
  PORT,
  SECRET,
  countingExporter,
  exported,
  needs,
  pinoDevNull,
  user,
} from './shared';

const app = new Elysia({
  ...(needs('signed') && { cookie: { secrets: SECRET, sign: ['sid', 'seen'] } }),
});

app.get('/health', () => 'ok');

// Plugins first: Elysia hooks apply to the routes registered after them.
if (needs('tracing', 'all')) {
  const { opentelemetry } = await import('@elysiajs/opentelemetry');
  const { BatchSpanProcessor } = await import('@opentelemetry/sdk-trace-base');

  app.use(
    opentelemetry({
      serviceName: 'bench',
      spanProcessors: [new BatchSpanProcessor(countingExporter)],
    }),
  );
}

if (needs('logger', 'all')) {
  const { logger } = await import('@bogeychan/elysia-logger');
  const pino = (await import('pino')).default;

  app.use(logger({ stream: pino.destination(pinoDevNull) }));
}

if (needs('cors', 'all')) {
  const { cors } = await import('@elysiajs/cors');

  app.use(cors({ origin: [ORIGIN], credentials: true }));
}

if (needs('helmet', 'all')) {
  const { helmet } = await import('elysia-helmet');

  app.use(helmet());
}

const routes = new Elysia({ prefix: GROUP === 'prefix' ? '/api' : '' })
  .get('/data', () => BIG)
  .get('/users/:id', ({ params }) => user(params.id))
  .get('/cors', () => ({ ok: true }))
  .post('/cors', () => ({ ok: true }))
  .get('/debug/spans', () => String(exported.spans));

app.use(routes);

if (needs('signed'))
  app
    .get('/signed/issue', ({ cookie: { sid } }) => {
      sid!.set({ value: 'abc123', path: '/', httpOnly: true, sameSite: 'lax' });

      return {};
    })
    .get('/signed', ({ cookie: { sid, seen } }) => {
      seen!.set({ value: '1', path: '/', httpOnly: true, sameSite: 'lax' });

      return { sid: sid!.value ?? null };
    });

if (needs('sse'))
  app.get('/sse', function* () {
    for (let i = 0; i < 10; i++) yield sse({ data: { i } });
  });

if (needs('upload'))
  app.post(
    '/upload',
    ({ body, set }) => {
      set.status = 201;

      return { name: body.name, size: body.file.size };
    },
    { body: t.Object({ name: t.String(), file: t.File() }) },
  );

app.listen(PORT);
