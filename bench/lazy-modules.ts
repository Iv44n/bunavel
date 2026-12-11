/**
 * Boot time with and without lazy loading, for a sample CLI whose reports feature pulls in big
 * libraries (mongoose, typeorm, graphql) and 150 providers. Each variant runs as a fresh
 * process (a cold start), alternating, BENCH_RUNS times (default 15); it reports the median
 * ms from process start to a ready context, to the command done, and the process's wall time.
 *
 *   bun bench/lazy-modules.ts
 *
 * - eager: the reports module is imported at boot (the usual way).
 * - lazy: it is loaded by LazyModuleLoader, only by the `report` command.
 */
const RUNS = Number(process.env.BENCH_RUNS ?? 15);
const dir = new URL('./lazy-modules/', import.meta.url).pathname;

const variants = [
  { name: 'eager, greet', file: 'app-eager.ts', arg: 'greet' },
  { name: 'lazy, greet', file: 'app-lazy.ts', arg: 'greet' },
  { name: 'eager, report', file: 'app-eager.ts', arg: 'report' },
  { name: 'lazy, report', file: 'app-lazy.ts', arg: 'report' },
];

type Sample = { ready: number; done: number; wall: number };
const samples = new Map<string, Sample[]>(variants.map((v) => [v.name, []]));

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);

  return s[Math.floor(s.length / 2)]!;
};

// One warm-up of each (the OS file cache), not counted.
for (const v of variants) Bun.spawnSync(['bun', dir + v.file, v.arg]);

for (let i = 0; i < RUNS; i++) {
  for (const v of variants) {
    const started = performance.now();
    const out = Bun.spawnSync(['bun', dir + v.file, v.arg], { stderr: 'inherit' });
    const wall = performance.now() - started;
    const { ready, done } = JSON.parse(out.stdout.toString()) as Sample;

    samples.get(v.name)!.push({ ready, done, wall });
  }
}

console.log(`${RUNS} cold starts each (median ms)\n`);
console.log('variant         ready   done   wall');

for (const v of variants) {
  const list = samples.get(v.name)!;
  const row = [list.map((s) => s.ready), list.map((s) => s.done), list.map((s) => s.wall)].map(
    (xs) => median(xs).toFixed(1).padStart(6),
  );

  console.log(`${v.name.padEnd(14)} ${row.join(' ')}`);
}
