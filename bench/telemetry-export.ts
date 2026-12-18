// OTLP export on the main thread vs in a Bun Worker (`exporter: { worker: true }`), and gzip
// vs none. Two parts:
//   micro: the main thread's synchronous cost of handing one 512-span batch to the exporter
//          (in process: encode + gzip; worker: copy + postMessage), and the thread's CPU.
//   http:  a traced route under `oha` load, every request sampled and exported to a collector
//          stub in another process: req/s, p99, main-thread CPU (process.threadCpuUsage) per
//          request, the process's CPU (every thread) and spans exported / dropped.
// Each http mode runs in a fresh server process, shuffled every round; medians are reported.
//
//   bun bench/telemetry-export.ts               # SECONDS=5 CONNS=64 RUNS=3
//   bun bench/telemetry-export.ts micro
//   bun bench/telemetry-export.ts http
import { Bunavel, Controller, Get, inject, Module, type Ctx } from 'bunavel';
import {
  OtlpTraceExporter,
  OtlpWorkerExporter,
  SpanKind,
  SpanStatusCode,
  Telemetry,
  TelemetryModule,
  alwaysOn,
  type SpanData,
  type SpanExporter,
} from 'bunavel/telemetry';

const [, , role = 'all', ...args] = process.argv;
const MODES = ['off', 'main', 'main-nogzip', 'worker', 'main-proto', 'worker-proto'] as const;

type Mode = (typeof MODES)[number];

function collector(): void {
  const server = Bun.serve({ port: 0, fetch: () => new Response('{}') });

  console.log(`PORT ${server.port}`);
}

async function spawnCollector(): Promise<{ url: string; stop: () => void }> {
  const proc = Bun.spawn(['bun', import.meta.path, 'collector'], { stdout: 'pipe' });
  const reader = proc.stdout.getReader();
  let out = '';

  while (!out.includes('\n')) out += new TextDecoder().decode((await reader.read()).value);

  return { url: `http://127.0.0.1:${out.match(/PORT (\d+)/)![1]}`, stop: () => proc.kill() };
}

async function serve(mode: Mode, port: number, collectorUrl: string): Promise<void> {
  @Controller('/users')
  class Users {
    @Get('/:id')
    get(ctx: Ctx<'/:id'>) {
      return { id: ctx.params.id, name: 'Ada' };
    }
  }
  @Controller('/__bench')
  class Probe {
    private readonly telemetry = inject(Telemetry);

    @Get('/cpu')
    cpu() {
      return {
        main: process.threadCpuUsage(),
        all: process.cpuUsage(),
        stats: this.telemetry.stats,
      };
    }
  }
  @Module({
    imports: [
      TelemetryModule.forRoot({
        serviceName: 'bench',
        tracing: {
          sampler: alwaysOn,
          exporter:
            mode === 'off'
              ? false
              : {
                  endpoint: collectorUrl,
                  protocol: mode.endsWith('proto') ? 'http/protobuf' : 'http/json',
                  compression: mode.endsWith('nogzip') ? 'none' : 'gzip',
                  worker: mode.startsWith('worker'),
                },
        },
        metrics: false,
      }),
    ],
    controllers: [Users, Probe],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  await app.listen(port);
  console.log('READY');
}

function benchSpan(i: number): SpanData {
  const now = Bun.nanoseconds();

  return {
    name: 'GET /users/:id',
    kind: SpanKind.SERVER,
    traceId: crypto.randomUUID().replaceAll('-', ''),
    spanId: crypto.randomUUID().replaceAll('-', '').slice(0, 16),
    parentSpanId: undefined,
    traceState: undefined,
    traceFlags: 1,
    startNs: now - 250_000,
    endNs: now,
    attributes: {
      'http.request.method': 'GET',
      'http.route': '/users/:id',
      'url.path': `/users/${i}`,
      'url.scheme': 'http',
      'server.address': '127.0.0.1',
      'server.port': 3310,
      'network.protocol.version': '1.1',
      'user_agent.original': 'oha/1.4.5',
      'http.response.status_code': 200,
      'request.id': crypto.randomUUID(),
    },
    events: [],
    links: [],
    status: { code: SpanStatusCode.UNSET },
    droppedAttributes: 0,
    droppedEvents: 0,
  };
}

async function micro(): Promise<void> {
  const c = await spawnCollector();
  const batch = Array.from({ length: 512 }, (_, i) => benchSpan(i));
  const base = { url: `${c.url}/v1/traces`, headers: {}, timeoutMs: 10_000 };
  const json = { ...base, protocol: 'http/json' as const };
  const proto = { ...base, protocol: 'http/protobuf' as const };
  const gzip = 'gzip' as const;
  const exporters: Array<[string, SpanExporter]> = [
    ['main json gzip', new OtlpTraceExporter({ ...json, compression: gzip }, [])],
    ['main json none', new OtlpTraceExporter({ ...json, compression: 'none' }, [])],
    ['main proto gzip', new OtlpTraceExporter({ ...proto, compression: gzip }, [])],
    ['worker json gzip', new OtlpWorkerExporter('traces', { ...json, compression: gzip }, [])],
    ['worker json none', new OtlpWorkerExporter('traces', { ...json, compression: 'none' }, [])],
    ['worker proto gzip', new OtlpWorkerExporter('traces', { ...proto, compression: gzip }, [])],
  ];
  const n = Number(process.env.BATCHES ?? 300);

  console.log(`micro: ${n} batches of 512 spans, one at a time (sync = time in export() call)`);

  for (const [name, exporter] of exporters) {
    for (let i = 0; i < 20; i++) await exporter.export(batch, AbortSignal.timeout(10_000));

    const sync: number[] = [];
    const main0 = process.threadCpuUsage();
    const all0 = process.cpuUsage();
    const t0 = performance.now();

    for (let i = 0; i < n; i++) {
      const s = performance.now();
      const p = exporter.export(batch, AbortSignal.timeout(10_000));

      sync.push(performance.now() - s);

      if (!(await p).ok) throw new Error(`${name}: export failed`);
    }

    const wall = performance.now() - t0;
    const main = process.threadCpuUsage(main0);
    const all = process.cpuUsage(all0);

    sync.sort((a, b) => a - b);
    console.log(
      `  ${name.padEnd(18)} sync p50 ${sync[n >> 1]!.toFixed(3)} ms  p99 ${sync[Math.floor(n * 0.99)]!.toFixed(3)} ms` +
        `  main CPU ${((main.user + main.system) / 1000 / n).toFixed(3)} ms/batch` +
        `  all threads ${((all.user + all.system) / 1000 / n).toFixed(3)} ms/batch` +
        `  wall ${(wall / n).toFixed(3)} ms/batch`,
    );
    await exporter.shutdown?.();
  }

  c.stop();
}

interface Cpu {
  main: { user: number; system: number };
  all: { user: number; system: number };
  stats: { exported: number; dropped: number; failed: number };
}

async function http(): Promise<void> {
  const c = await spawnCollector();
  const seconds = process.env.SECONDS ?? '5';
  const conns = process.env.CONNS ?? '64';
  const runs = Number(process.env.RUNS ?? 3);
  const rows: Record<string, Array<Record<string, number>>> = {};

  for (let r = 0; r < runs; r++) {
    for (const mode of [...MODES].sort(() => Math.random() - 0.5)) {
      const port = 39_000 + Math.floor(Math.random() * 1000);
      const proc = Bun.spawn(['bun', import.meta.path, 'server', mode, String(port), c.url], {
        stdout: 'pipe',
        stderr: 'inherit',
      });
      const reader = proc.stdout.getReader();
      let out = '';

      while (!out.includes('READY')) out += new TextDecoder().decode((await reader.read()).value);

      const base = `http://127.0.0.1:${port}`;
      const url = `${base}/users/7`;
      const cpu = async () => (await (await fetch(`${base}/__bench/cpu`)).json()) as Cpu;

      await Bun.spawn(['oha', '-z', '1s', '-c', conns, '--no-tui', url], { stdout: 'ignore' })
        .exited;
      const before = await cpu();
      const oha = Bun.spawn(
        ['oha', '-z', `${seconds}s`, '-c', conns, '--no-tui', '--output-format', 'json', url],
        { stdout: 'pipe' },
      );
      const json = JSON.parse(await new Response(oha.stdout).text()) as {
        summary: { requestsPerSec: number; successRate: number };
        latencyPercentiles: { p99: number };
        statusCodeDistribution: Record<string, number>;
      };

      // Let the last batches go out before reading the counters.
      await Bun.sleep(300);
      const after = await cpu();
      const requests = Object.values(json.statusCodeDistribution).reduce((a, b) => a + b, 0);
      const us = (x: { user: number; system: number }) => x.user + x.system;

      (rows[mode] ??= []).push({
        rps: json.summary.requestsPerSec,
        p99: json.latencyPercentiles.p99 * 1000,
        mainPer1k: (((us(after.main) - us(before.main)) / requests) * 1000) / 1000,
        allPer1k: (((us(after.all) - us(before.all)) / requests) * 1000) / 1000,
        exported: after.stats.exported - before.stats.exported,
        dropped: after.stats.dropped - before.stats.dropped,
        requests,
      });
      proc.kill();
      await proc.exited;
    }
  }

  c.stop();
  const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
  const pick = (mode: string, k: string) => median(rows[mode]!.map((row) => row[k]!));

  console.log(
    `http: ${runs} runs x ${seconds}s, ${conns} connections, medians (CPU: ms per 1000 requests)`,
  );
  console.log('  mode           req/s     p99 ms  main CPU  all CPU   exported/s  dropped/s');

  for (const mode of MODES) {
    const secs = Number(seconds);

    console.log(
      `  ${mode.padEnd(12)} ${(pick(mode, 'rps') / 1000).toFixed(1).padStart(6)}k  ${pick(mode, 'p99').toFixed(2).padStart(7)}  ${pick(mode, 'mainPer1k').toFixed(1).padStart(8)}  ${pick(mode, 'allPer1k').toFixed(1).padStart(7)}  ${Math.round(
        pick(mode, 'exported') / secs,
      )
        .toString()
        .padStart(10)}  ${Math.round(pick(mode, 'dropped') / secs)
        .toString()
        .padStart(9)}`,
    );
  }
}

if (role === 'collector') collector();
else if (role === 'server') await serve(args[0] as Mode, Number(args[1]), args[2]!);
else {
  if (role === 'all' || role === 'micro') await micro();

  if (role === 'all' || role === 'http') await http();
}
