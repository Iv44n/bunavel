// Errors that escape to the process recorded as spans: uncaught exceptions by default
// (uncaughtExceptionMonitor, passive), unhandled rejections when asked; the process exits,
// or lives on, exactly as Bun alone would have it.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bunavel, Module } from 'bunavel';
import {
  BatchSpanProcessor,
  InMemorySpanExporter,
  SpanKind,
  Telemetry,
  TelemetryModule,
  trace,
  traceIdRatio,
  type ErrorTrackingOptions,
  type SpanSkipRule,
} from 'bunavel/telemetry';
import { OtlpCollector } from './fixtures/otlp-collector';

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

async function start(errors?: ErrorTrackingOptions, ratio?: number, skip?: SpanSkipRule[]) {
  const exporter = new InMemorySpanExporter();
  const sampler = ratio === undefined ? undefined : traceIdRatio(ratio);

  @Module({
    imports: [
      TelemetryModule.forRoot({ tracing: { exporter, errors, sampler, skip }, metrics: false }),
    ],
  })
  class M {}
  const app = await Bunavel.create(M);

  opened.push(app);
  await app.init();

  return { app, exporter, flush: () => app.get(Telemetry).forceFlush() };
}

/** Emits an unhandled rejection with a listener of the test's own, so nothing exits. */
function emitRejection(reason: unknown): void {
  const keep = (): void => {};

  process.on('unhandledRejection', keep);

  try {
    process.emit('unhandledRejection', reason, Promise.resolve());
  } finally {
    process.off('unhandledRejection', keep);
  }
}

/**
 * What the monitor sees, with an uncaughtException listener of the test's own on: bunavel
 * then stays passive (without one it would take the exit itself).
 */
function monitor(error: unknown, origin: 'uncaughtException' | 'unhandledRejection'): void {
  const keep = (): void => {};

  process.on('uncaughtException', keep);

  try {
    process.emit('uncaughtExceptionMonitor', error as Error, origin);
  } finally {
    process.off('uncaughtException', keep);
  }
}

describe('unhandled errors in process', () => {
  test('an uncaught exception becomes an ERROR span with the exception event', async () => {
    const { exporter, flush } = await start();

    monitor(new Error('escaped', { cause: new Error('root') }), 'uncaughtException');
    await flush();
    const span = exporter.find('uncaughtException')!;

    expect(span.status).toEqual({ code: 2, message: 'escaped' });
    expect(span.attributes['error.type']).toBe('Error');
    expect(span.events[0]!.attributes!['exception.stacktrace']).toContain('Caused by: Error: root');
  });

  test('rejections are not recorded unless asked', async () => {
    const { exporter, flush } = await start();

    emitRejection(new Error('quiet'));
    await flush();

    expect(exporter.find('unhandledRejection')).toBeUndefined();
  });

  test('recorded once when strict mode reports it to both events; again when it escapes again', async () => {
    const { exporter, flush } = await start({ unhandled: true });
    const reason = new Error('rejected with token=abc123SECRETvalue');

    monitor(reason, 'unhandledRejection');
    emitRejection(reason);
    await flush();

    expect(exporter.spans.filter((s) => s.name === 'unhandledRejection')).toHaveLength(1);
    expect(JSON.stringify(exporter.spans)).not.toContain('abc123SECRETvalue');

    // A later escape of the same error, or of an equal primitive, is recorded again.
    await Promise.resolve();
    emitRejection(reason);
    emitRejection('same');
    await Promise.resolve();
    emitRejection('same');
    await flush();

    expect(exporter.spans.filter((s) => s.name === 'unhandledRejection')).toHaveLength(4);
  });

  test('always sampled, even under a sampler that drops everything else', async () => {
    const { exporter, flush } = await start(undefined, 0);

    monitor(new Error('rare'), 'uncaughtException');
    await flush();

    expect(exporter.find('uncaughtException')).toBeDefined();
  });

  test('never skipped by a skip rule, however broad', async () => {
    const { app, exporter, flush } = await start(undefined, undefined, [
      { kind: SpanKind.INTERNAL },
      { name: /Exception|Rejection/ },
    ]);

    monitor(new Error('kept'), 'uncaughtException');
    await flush();

    expect(exporter.find('uncaughtException')).toBeDefined();
    expect(app.get(Telemetry).stats.skipped).toBe(0);
  });

  test('a root span, linked to the span whose code was running when there is one', async () => {
    const { exporter, flush } = await start();
    let active: string | undefined;

    trace.startActiveSpan('outer', (span) => {
      active = span?.spanId;
      monitor(new Error('inner'), 'uncaughtException');
    });
    await flush();
    const span = exporter.find('uncaughtException')!;

    expect(span.parentSpanId).toBeUndefined();
    expect(span.links[0]?.spanId).toBe(active!);
  });

  test('crash spans are kept when the export queue is full, and go first', async () => {
    const exporter = new InMemorySpanExporter();
    const processor = new BatchSpanProcessor(exporter, {
      maxQueueSize: 3,
      // Larger than the queue: nothing is exported until the flush.
      maxExportBatchSize: 4,
      scheduledDelayMillis: 60_000,
      exportTimeoutMillis: 1000,
    });
    const span = (name: string, priority = false) =>
      ({ name, priority }) as unknown as Parameters<BatchSpanProcessor['onEnd']>[0];

    for (const name of ['a', 'b', 'c']) processor.onEnd(span(name));

    processor.onEnd(span('d')); // dropped: the queue is full

    // Each evicts the oldest ordinary span, never an earlier crash span.
    for (const name of ['crash1', 'crash2', 'crash3']) processor.onEnd(span(name, true));

    processor.onEnd(span('crash4', true)); // only crash spans left: the oldest of them goes
    await processor.forceFlush();

    expect(exporter.spans.map((s) => s.name)).toEqual(['crash2', 'crash3', 'crash4']);
    expect(processor.stats.dropped).toBe(5);
  });

  test('listeners come with the first app and go with the last', async () => {
    const rejections = process.listenerCount('unhandledRejection');
    const monitors = process.listenerCount('uncaughtExceptionMonitor');
    const a = await start({ unhandled: true });
    const b = await start();

    expect(process.listenerCount('unhandledRejection')).toBe(rejections + 1);
    expect(process.listenerCount('uncaughtExceptionMonitor')).toBe(monitors + 1);

    await a.app.close();
    // b records exceptions only: the rejection listener goes.
    expect(process.listenerCount('unhandledRejection')).toBe(rejections);
    expect(process.listenerCount('uncaughtExceptionMonitor')).toBe(monitors + 1);
    await b.app.close();
    expect(process.listenerCount('uncaughtExceptionMonitor')).toBe(monitors);

    await start({ unhandled: false });
    expect(process.listenerCount('uncaughtExceptionMonitor')).toBe(monitors);
  });
});

describe('the process exits as Bun alone would have it', () => {
  const fixture = join(import.meta.dir, 'fixtures', 'unhandled-errors.ts');

  async function run(
    action: string,
    flags: string[] = [],
    bunFlags: string[] = [],
    killAfterMs?: number,
    env: Record<string, string> = {},
  ): Promise<{ code: number; out: string; stderr: string; killed: boolean }> {
    const dir = mkdtempSync(join(tmpdir(), 'bunavel-unhandled-'));
    const file = join(dir, 'out.txt');

    try {
      const proc = Bun.spawn(['bun', ...bunFlags, fixture, action, file, ...flags], {
        stdout: 'ignore',
        stderr: 'pipe',
        // Bun on Linux adds a `::error` annotation to its own print under GitHub Actions, which
        // bunavel's print does not: compare the plain layouts.
        env: { ...process.env, GITHUB_ACTIONS: '', ...env },
      });
      const timer =
        killAfterMs === undefined ? undefined : setTimeout(() => proc.kill(), killAfterMs);
      const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
      let out = '';

      clearTimeout(timer);

      try {
        out = readFileSync(file, 'utf8');
      } catch {}

      return { code, out, stderr, killed: proc.killed };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** The exit code without tracking, for the same scenario. */
  async function baseline(action: string, flags: string[], bunFlags: string[] = []) {
    return (await run(action, [...flags, 'untracked'], bunFlags)).code;
  }

  test('an uncaught exception: exit 1, the span exported first', async () => {
    const { code, out } = await run('throw');

    expect(code).toBe(await baseline('throw', []));
    expect(code).toBe(1);
    expect(out).toContain('"name":"uncaughtException"');
    expect(out).toContain('Caused by: Error: root cause');
    expect(out).not.toContain('alive');
  });

  test('spans held by the collapse stage go out before the exit too', async () => {
    const { code, out } = await run('throw', ['collapse']);

    expect(code).toBe(1);
    expect(out).toContain('"name":"uncaughtException"');
    // The first one, kept, and the summary of the two folded after it.
    expect(out.match(/"name":"Users\.load"/g)).toHaveLength(2);
  });

  test('an uncaught exception the app handles: it lives on, still recorded', async () => {
    const { code, out } = await run('throw', ['on-exception']);

    expect(code).toBe(0);
    expect(out).toContain('"name":"uncaughtException"');
    expect(out).toContain('alive');
  });

  test('through the SDK bridge, the provider is flushed before bunavel exits', async () => {
    const { code, out } = await run('reject', ['rejections', 'bridge']);

    expect(code).toBe(1);
    expect(out).toContain('bridged unhandledRejection');
  });

  test('an app handler that logs and exits: the span was already exported', async () => {
    const { code, out } = await run('throw', ['on-exception-exit']);

    expect(code).toBe(1);
    expect(out).toContain('"name":"uncaughtException"');
  });

  test('evaluated twice (bun --hot): one listener, one record, one print', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bunavel-unhandled-'));
    const file = join(dir, 'out.txt');
    const twice = join(import.meta.dir, 'fixtures', 'unhandled-twice.ts');

    try {
      const proc = Bun.spawn(['bun', twice, file], { stdout: 'ignore', stderr: 'pipe' });
      const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
      const out = readFileSync(file, 'utf8');

      expect(code).toBe(1);
      expect(out).toContain('listeners 1');
      expect(out.match(/^record/gm)).toHaveLength(1);
      expect(stderr.match(/^error: rejected twice/gm)).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('sampled out by the app, a crash is still exported', async () => {
    expect((await run('throw', ['sampled-out'])).out).toContain('"name":"uncaughtException"');
  });

  for (const action of ['reject-object', 'reject']) {
    test(`a rejection is printed in Bun's layout (${action})`, async () => {
      const tracked = await run(action, ['rejections']);
      const untracked = await run(action, ['untracked']);

      expect(tracked.code).toBe(untracked.code);
      expect(tracked.stderr).toBe(untracked.stderr);
    });
  }

  for (const [env, cli] of [
    ['--unhandled-rejections=none', '--unhandled-rejections=throw'],
    ['--unhandled-rejections=strict', '--unhandled-rejections=warn'],
  ] as const) {
    test(`BUN_OPTIONS ${env} with ${cli} on the command line: the last one wins`, async () => {
      const options = { BUN_OPTIONS: env };
      const tracked = await run('reject', ['rejections'], [cli], undefined, options);
      const untracked = await run('reject', ['untracked'], [cli], undefined, options);

      expect(tracked.code).toBe(untracked.code);
      expect(tracked.out.includes('alive')).toBe(untracked.out.includes('alive'));
      expect(tracked.out.match(/"name":"unhandledRejection"/g)).toHaveLength(1);
    });
  }

  test('rejections not tracked by default: Bun alone decides', async () => {
    const { code, out } = await run('reject');

    expect(code).toBe(1);
    expect(out).not.toContain('unhandledRejection');
  });

  for (const mode of ['strict', 'throw']) {
    test(`by default, a rejection Bun raises (${mode}) is recorded, passively`, async () => {
      const flags = [`--unhandled-rejections=${mode}`];
      const { code, out } = await run('reject', [], flags);

      expect(code).toBe(await baseline('reject', [], flags));
      expect(out.match(/"name":"unhandledRejection"/g)).toHaveLength(1);
    });
  }

  test('a tracked rejection under strict with a string reason: recorded once', async () => {
    const strict = ['--unhandled-rejections=strict'];
    const { code, out } = await run('reject-string', ['rejections'], strict);

    expect(code).toBe(await baseline('reject-string', [], strict));
    expect(out.match(/"name":"unhandledRejection"/g)).toHaveLength(1);
  });

  for (const flag of ['--watch', '--hot']) {
    test(`a tracked rejection under ${flag}: the process stays up, as it would`, async () => {
      const tracked = await run('reject', ['rejections'], [flag], 1500);
      const untracked = await run('reject', ['untracked'], [flag], 1500);

      expect(untracked.killed).toBe(true);
      expect(tracked.killed).toBe(true);
      expect(tracked.stderr).toContain('rejected');
      expect(tracked.out).toContain('"name":"unhandledRejection"');
    });
  }

  for (const [label, action, flags, bunFlags, span] of [
    ['a default-mode rejection', 'reject', ['rejections'], [], 'unhandledRejection'],
    ['an uncaught exception', 'throw', [], [], 'uncaughtException'],
    [
      'a throw-mode rejection Bun raises',
      'reject',
      [],
      ['--unhandled-rejections=throw'],
      'unhandledRejection',
    ],
    [
      'recording rejections only, a strict-mode rejection',
      'reject',
      ['rejections', 'no-exceptions'],
      ['--unhandled-rejections=strict'],
      'unhandledRejection',
    ],
    [
      'recording rejections only, a throw-mode rejection Bun raises',
      'reject',
      ['rejections', 'no-exceptions'],
      ['--unhandled-rejections=throw'],
      'unhandledRejection',
    ],
  ] as const) {
    test(`${label}: bunavel ends the process after the OTLP export`, async () => {
      const collector = new OtlpCollector().start();

      try {
        const otlp = `otlp=${collector.url}/v1/traces`;
        const { code } = await run(action, [...flags, otlp], [...bunFlags]);

        expect(code).toBe(await baseline(action, [...flags], [...bunFlags]));
        expect(collector.spans().some((s) => s.name === span)).toBe(true);
      } finally {
        await collector.stop();
      }
    });
  }

  test('an uncaught exception under --watch: printed, the process stays up', async () => {
    const tracked = await run('throw', [], ['--watch'], 1500);
    const untracked = await run('throw', ['untracked'], ['--watch'], 1500);

    expect(untracked.killed).toBe(true);
    expect(tracked.killed).toBe(true);
    expect(tracked.stderr).toContain('error: escaped');
  });

  for (const [label, flags, bunFlags] of [
    ['alone', [], []],
    ['with the app handling uncaught exceptions', ['on-exception'], []],
    ['with an app rejection listener', ['on-rejection'], []],
    ['with a once listener registered before boot', ['once-rejection'], []],
    ['under warn-with-error-code', [], ['--unhandled-rejections=warn-with-error-code']],
    ['under strict', [], ['--unhandled-rejections=strict']],
    [
      'under strict, the app handling uncaught exceptions',
      ['on-exception'],
      ['--unhandled-rejections=strict'],
    ],
    ['under an explicit throw', [], ['--unhandled-rejections=throw']],
    [
      'under an explicit throw, with an app rejection listener',
      ['on-rejection'],
      ['--unhandled-rejections=throw'],
    ],
    [
      'under an explicit throw, the app handling uncaught exceptions',
      ['on-exception'],
      ['--unhandled-rejections=throw'],
    ],
    ['under warn', [], ['--unhandled-rejections=warn']],
    [
      'recording rejections only, under strict',
      ['no-exceptions'],
      ['--unhandled-rejections=strict'],
    ],
    [
      'recording rejections only, under an explicit throw',
      ['no-exceptions'],
      ['--unhandled-rejections=throw'],
    ],
    [
      'recording rejections only, under an explicit throw, with an app rejection listener',
      ['no-exceptions', 'on-rejection'],
      ['--unhandled-rejections=throw'],
    ],
  ] as const) {
    test(`a tracked rejection ${label}: same exit, recorded once`, async () => {
      const { code, out, stderr } = await run('reject', ['rejections', ...flags], [...bunFlags]);

      expect(code).toBe(await baseline('reject', [...flags], [...bunFlags]));
      expect(out.match(/"name":"unhandledRejection"/g)).toHaveLength(1);
      expect(out).not.toContain('"name":"uncaughtException"');

      if (label === 'alone') {
        expect(code).toBe(1);
        expect(stderr).toContain('rejected');
        expect(stderr).toContain(`Bun v${Bun.version}`);
      }

      if (label === 'under warn-with-error-code') {
        expect(code).toBe(1);
        expect(stderr).toContain('UnhandledPromiseRejectionWarning');
        expect(out).toContain('alive');
      }
    });
  }
});
