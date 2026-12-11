/**
 * Response compression: throughput and server CPU for a 10 KB and a 100 KB JSON response,
 * with compression off, and with gzip, br and zstd at the default ('fast') levels. The server
 * runs in its own process (BENCH_BUN picks its bun binary, e.g. a canary build) and serializes
 * the JSON on every request; the load comes from oha.
 *
 *   bun bench/compression.ts
 *   BENCH_BUN=/path/to/bun-canary bun bench/compression.ts
 *
 * BENCH_SECONDS (default 5) per measurement and BENCH_CONNS (default 64) set the load.
 */
import { $ } from 'bun';

const ROLE = process.env.BENCH_ROLE;
const PORT = 4190;

if (ROLE === 'server') {
  const { Bunavel, Controller, Get, Module } = await import('bunavel');
  const row = (i: number) => ({
    id: i,
    name: `User ${i}`,
    email: `user${i}@example.com`,
    active: i % 3 === 0,
    tags: ['a', 'b'],
  });
  const ten = Array.from({ length: 115 }, (_, i) => row(i));
  const hundred = Array.from({ length: 1150 }, (_, i) => row(i));

  @Controller()
  class Bench {
    @Get('/10k')
    ten() {
      return ten;
    }
    @Get('/100k')
    hundred() {
      return hundred;
    }
    @Get('/cpu')
    cpu() {
      return process.cpuUsage();
    }
  }
  @Module({ controllers: [Bench] })
  class M {}
  const app = await Bunavel.create(M);

  if (process.env.BENCH_COMPRESSION === '1')
    app.useCompression(
      process.env.BENCH_SYNC_LIMIT ? { syncLimit: Number(process.env.BENCH_SYNC_LIMIT) } : {},
    );

  await app.listen({ port: PORT, hostname: '127.0.0.1' });
} else {
  const oha = Bun.which('oha');

  if (!oha) throw new Error('bench/compression.ts needs oha (brew install oha)');

  const bun = process.env.BENCH_BUN ?? process.execPath;
  const SECONDS = Number(process.env.BENCH_SECONDS ?? 5);
  const CONNS = Number(process.env.BENCH_CONNS ?? 64);
  const version = (await $`${bun} --revision`.text()).trim();

  console.log(`server: bun ${version} · oha -c ${CONNS} · ${SECONDS}s per row\n`);
  console.log('variant           body    wire bytes      req/s   p50 ms   p99 ms   CPU µs/req');
  const variants: Array<{ name: string; compression: boolean; accept?: string }> = [
    { name: 'off', compression: false },
    { name: 'on, not accepted', compression: true },
    { name: 'gzip', compression: true, accept: 'gzip' },
    { name: 'br', compression: true, accept: 'br' },
    { name: 'zstd', compression: true, accept: 'zstd' },
  ];

  for (const v of variants) {
    const proc = Bun.spawn([bun, import.meta.path], {
      env: {
        ...process.env,
        BENCH_ROLE: 'server',
        BENCH_COMPRESSION: v.compression ? '1' : '0',
        NODE_ENV: 'production',
      },
      stdout: 'inherit',
      stderr: 'inherit',
    });

    try {
      const base = `http://127.0.0.1:${PORT}`;

      for (let i = 0; ; i++) {
        try {
          await fetch(`${base}/cpu`);
          break;
        } catch {
          if (i > 100) throw new Error('server did not start');

          await Bun.sleep(50);
        }
      }

      for (const path of ['/10k', '/100k']) {
        const headers = v.accept ? ['-H', `accept-encoding: ${v.accept}`] : [];
        const probe = await fetch(base + path, {
          headers: v.accept ? { 'accept-encoding': v.accept } : {},
          decompress: false,
        } as RequestInit);
        const wire = (await probe.arrayBuffer()).byteLength;

        await $`${oha} -z 1s -c ${CONNS} --no-tui --disable-compression --output-format json ${headers} ${base + path}`.quiet();

        const cpu = async () => {
          const u = (await (await fetch(`${base}/cpu`)).json()) as { user: number; system: number };

          return u.user + u.system;
        };

        const before = await cpu();
        const out = JSON.parse(
          await $`${oha} -z ${SECONDS}s -c ${CONNS} --no-tui --disable-compression --output-format json ${headers} ${base + path}`.text(),
        );
        const used = (await cpu()) - before;
        const ok = (out.statusCodeDistribution?.['200'] ?? 0) as number;
        const rps = ok / (out.summary.total as number);

        console.log(
          `${v.name.padEnd(16)} ${path.padEnd(6)} ${String(wire).padStart(11)} ${Math.round(rps).toLocaleString().padStart(10)} ${(out.latencyPercentiles.p50 * 1000).toFixed(2).padStart(8)} ${(out.latencyPercentiles.p99 * 1000).toFixed(2).padStart(8)} ${(used / ok).toFixed(1).padStart(12)}`,
        );
      }
    } finally {
      proc.kill();
      await proc.exited;
    }
  }
}
