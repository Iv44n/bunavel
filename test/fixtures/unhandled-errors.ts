// An app with telemetry whose error escapes to the process. Usage:
//   bun test/fixtures/unhandled-errors.ts <throw|reject|reject-string|reject-object> <out file> [flags...]
// Flags: `rejections` (record rejections), `on-rejection` / `once-rejection` (the app's own
// rejection listener, `once` registered before boot), `on-exception` (the app's own
// uncaughtException listener; `on-exception-exit`: one that logs and exits), `no-exceptions`
// (record rejections only, not uncaught exceptions), `sampled-out` (an alwaysOff sampler), `untracked` (no
// unhandled-error tracking: what Bun does on its own), `otlp=<url>` (export over OTLP/HTTP
// to that collector instead of the out file), `bridge` (spans go to a fake OpenTelemetry SDK
// whose provider writes them on forceFlush(), 50 ms later), `collapse` (collapsing on, with
// identical sibling spans held by the collapse stage when the error escapes).
// Spans are written to the out file as the exporter gets them, synchronously, so they are
// there even when the process exits on the error; `alive` is written if it lives on.
import { appendFileSync } from 'node:fs';
import { Bunavel, Module } from 'bunavel';
import { alwaysOff, Telemetry, TelemetryModule, type SpanData } from 'bunavel/telemetry';

const [action = 'throw', out = '/dev/null', ...flags] = process.argv.slice(2);
const has = (flag: string): boolean => flags.includes(flag);
const otlp = flags.find((f) => f.startsWith('otlp='))?.slice(5);

if (has('once-rejection')) process.once('unhandledRejection', () => {});

const exporter = {
  export(spans: readonly SpanData[]) {
    for (const s of spans)
      appendFileSync(
        out,
        `${JSON.stringify({ name: s.name, status: s.status, events: s.events })}\n`,
      );

    return Promise.resolve({ ok: true as const });
  },
};

/** A fake @opentelemetry/api with an SDK provider that only writes its spans on forceFlush(). */
const pending: string[] = [];
const fakeApi = {
  ROOT_CONTEXT: {},
  trace: {
    getTracerProvider: () => ({
      forceFlush: async () => {
        await Bun.sleep(50);

        for (const name of pending.splice(0)) appendFileSync(out, `bridged ${name}\n`);
      },
    }),
    setSpanContext: (_ctx: unknown, sc: object) => sc,
    getTracer: () => ({
      startSpan(name: string) {
        let current = name;

        return {
          spanContext: () => ({
            traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
            spanId: '00f067aa0ba902b7',
            traceFlags: 1,
          }),
          isRecording: () => true,
          setAttributes() {},
          addEvent() {},
          setStatus() {},
          updateName: (n: string) => void (current = n),
          end: () => void pending.push(current),
        };
      },
    }),
  },
};

@Module({
  imports: [
    TelemetryModule.forRoot({
      tracing: {
        exporter: otlp ? { url: otlp } : exporter,
        openTelemetryApi: has('bridge') ? fakeApi : false,
        sampler: has('sampled-out') ? alwaysOff : undefined,
        collapse: has('collapse') ? { keep: 1 } : undefined,
        errors: {
          unhandled: has('untracked')
            ? false
            : { exceptions: !has('no-exceptions'), rejections: has('rejections') },
        },
      },
      metrics: false,
    }),
  ],
})
class AppModule {}

const app = await Bunavel.create(AppModule);

await app.init();

if (has('on-rejection')) process.on('unhandledRejection', () => {});

if (has('on-exception')) process.on('uncaughtException', () => {});

// The usual handler: log, then exit.
if (has('on-exception-exit'))
  process.on('uncaughtException', (error) => {
    console.error(error);
    process.exit(1);
  });

// Ended siblings under a parent still open: the collapse stage holds them, so only a flush
// through it (not the processor's alone) exports them before the exit.
if (has('collapse')) {
  const tracer = app.get(Telemetry).tracer!;
  const root = tracer.startSpan('handler', 1, undefined);

  for (let i = 0; i < 3; i++)
    tracer
      .startSpan('Users.load', 1, root.spanContext(), undefined, {
        'code.function.name': 'Users.load',
      })
      .end();
}

if (action === 'throw')
  setTimeout(() => {
    throw new Error('escaped', { cause: new Error('root cause') });
  }, 1);
else if (action === 'reject-string') void Promise.reject('plain reason');
else if (action === 'reject-object') void Promise.reject({ a: 1, nested: { b: 2 } });
else void Promise.reject(new Error('rejected'));

// Still running: a surviving app's spans go out with the next batch, flushed here.
setTimeout(() => {
  void app
    .get(Telemetry)
    .forceFlush()
    .then(() => appendFileSync(out, 'alive\n'));
}, 100);
