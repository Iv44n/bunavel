// HTTP overhead of observability: one route served with nothing, LoggerModule (access logs to
// /dev/null, default options), TelemetryModule tracing (every request sampled out, or sampled
// and exported to an OTLP collector stub), metrics alone, and logger plus tracing. Each mode
// runs in a fresh server process, in a shuffled order every round (interleaved, so drift on
// a busy machine hits every mode alike); `oha` drives the load; medians are reported.
//
//   bun bench/observability.ts            # SECONDS=5 CONNS=64 RUNS=3
//   bun bench/observability.ts server <mode> <port>   (internal)
import { Bunavel, Controller, Get, Module, type Ctx } from 'bunavel';

const [, , role, modeArg, portArg] = process.argv;

if (role === 'server') {
  const mode = modeArg!;
  const imports: unknown[] = [];

  if (mode.includes('logger')) {
    const { LoggerModule } = await import('bunavel/logger');

    imports.push(LoggerModule.forRoot({ format: 'json', destination: { path: '/dev/null' } }));
  }

  if (mode.includes('tracing')) {
    const { TelemetryModule, alwaysOn } = await import('bunavel/telemetry');
    // A collector that accepts everything, so export cost is in the numbers.
    const collector = Bun.serve({ port: 0, fetch: () => new Response('{}') });

    imports.push(
      TelemetryModule.forRoot({
        serviceName: 'bench',
        tracing: {
          sampler: alwaysOn,
          exporter: { endpoint: `http://127.0.0.1:${collector.port}` },
        },
        metrics: false,
      }),
    );
  }

  if (mode.includes('sampled-out')) {
    const { TelemetryModule, alwaysOff } = await import('bunavel/telemetry');

    imports.push(
      TelemetryModule.forRoot({ tracing: { sampler: alwaysOff, exporter: false }, metrics: false }),
    );
  }

  if (mode === 'metrics') {
    const { TelemetryModule } = await import('bunavel/telemetry');

    imports.push(TelemetryModule.forRoot({ tracing: false }));
  }

  @Controller('/users')
  class Users {
    @Get('/:id')
    get(ctx: Ctx<'/:id'>) {
      return { id: ctx.params.id, name: 'Ada' };
    }
  }
  @Module({ imports: imports as never[], controllers: [Users] })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  await app.listen(Number(portArg));
  console.log('READY');
} else {
  const modes = ['plain', 'logger', 'sampled-out', 'metrics', 'tracing', 'logger+tracing'];
  const seconds = process.env.SECONDS ?? '5';
  const conns = process.env.CONNS ?? '64';
  const runs = Number(process.env.RUNS ?? 3);
  const results: Record<string, number[]> = {};

  for (let r = 0; r < runs; r++) {
    for (const mode of [...modes].sort(() => Math.random() - 0.5)) {
      const port = 39_000 + Math.floor(Math.random() * 1000);
      const server = Bun.spawn(['bun', import.meta.path, 'server', mode, String(port)], {
        stdout: 'pipe',
        stderr: 'inherit',
      });
      const reader = server.stdout.getReader();
      let out = '';

      while (!out.includes('READY')) out += new TextDecoder().decode((await reader.read()).value);

      const url = `http://127.0.0.1:${port}/users/7`;

      await Bun.spawn(['oha', '-z', '1s', '-c', conns, '--no-tui', url], { stdout: 'ignore' })
        .exited;
      const oha = Bun.spawn(
        ['oha', '-z', `${seconds}s`, '-c', conns, '--no-tui', '--output-format', 'json', url],
        { stdout: 'pipe' },
      );
      const json = JSON.parse(await new Response(oha.stdout).text()) as {
        summary: { requestsPerSec: number };
      };

      (results[mode] ??= []).push(json.summary.requestsPerSec);
      server.kill();
      await server.exited;
    }
  }

  const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
  const base = median(results.plain!);

  for (const mode of modes) {
    const m = median(results[mode]!);

    console.log(
      `${mode.padEnd(16)} ${(m / 1000).toFixed(1).padStart(7)}k req/s  ${(((m - base) / base) * 100).toFixed(1).padStart(6)}%`,
    );
  }
}
