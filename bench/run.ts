import { $ } from 'bun';
import { coreScenarios } from './http/core';
import { featureScenarios, UPLOAD_FILE } from './http/features';
import {
  CLIENTS,
  CONNS,
  aggregate,
  check,
  measure,
  oha,
  reportNoisy,
  rotate,
  waitUp,
  type Scenario,
} from './http/harness';
import { assertAlive, assertPortFree, requireLineup, resultsFile } from './http/guards';
import { awake, quiet, waitIdle } from './http/idle';
import { UPLOAD_BOUNDARY } from './servers/features/shared';

/**
 *   bun run.ts [server,...]                 # the core scenarios (results.json)
 *   SUITE=features bun run.ts [server,...]  # HTTP features (results-features.json)
 *
 * SCENARIOS=a,b filters scenarios by name; RUNS, SECONDS, CLIENTS and CONNS set the length.
 */
const SUITE = process.env.SUITE === 'features' ? 'features' : 'core';
const scenarios: Scenario[] = SUITE === 'features' ? featureScenarios : coreScenarios;
const only_scenarios = process.env.SCENARIOS?.split(',');
const NEST = `${import.meta.dir}/servers/nest`;
const FNEST = `${import.meta.dir}/servers/features/nest`;

type Cmd = { cmd: string[]; cwd: string; env?: Record<string, string> };
const nest = (runtime: 'bun' | 'node', adapter: string): { core: Cmd; features: Cmd } => ({
  core: {
    cmd: runtime === 'bun' ? ['bun', 'main.ts'] : ['node', 'dist/main.js'],
    cwd: NEST,
    env: { ADAPTER: adapter },
  },
  features: {
    // The OpenTelemetry SDK must load before the app (its instrumentations patch modules on import).
    cmd:
      runtime === 'bun'
        ? ['bun', '--preload', './tracing.ts', 'main.ts']
        : ['node', '--import', './dist/tracing.js', 'dist/main.js'],
    cwd: FNEST,
    env: { ADAPTER: adapter },
  },
});
const bunServer = (file: string) => ({
  core: { cmd: ['bun', `servers/${file}.ts`], cwd: import.meta.dir },
  features: { cmd: ['bun', `servers/features/${file}.ts`], cwd: import.meta.dir },
});
const servers: Record<string, { core: Cmd; features?: Cmd }> = {
  'raw Bun.serve': { core: { cmd: ['bun', 'servers/raw.ts'], cwd: import.meta.dir } },
  bunavel: bunServer('bunavel'),
  elysia: bunServer('elysia'),
  hono: bunServer('hono'),
  'nest:node-adapter @bun': nest('bun', 'node'),
  'nest:node-adapter @node': nest('node', 'node'),
  'nest:fastify @bun': nest('bun', 'fastify'),
  'nest:fastify @node': nest('node', 'fastify'),
  'nest:express @bun': nest('bun', 'express'),
  'nest:express @node': nest('node', 'express'),
};

const SECONDS = Number(process.env.SECONDS ?? 5);
/** Full passes over the matrix; the results file gets the median req/s per row. */
const RUNS = Math.max(1, Math.floor(Number(process.env.RUNS ?? 1)) || 1);
const PORT = Number(process.env.BENCH_PORT ?? 4100);
const BASE = `http://127.0.0.1:${PORT}`;

// Static files for the 'static' group: deterministic text, exactly 1 KiB and 100 KiB.
const STATIC_DIR = `${import.meta.dir}/public`;
const line =
  'The quick brown fox jumps over the lazy dog. 0123456789 abcdefghijklmnopqrstuvwxyz!\n';
const text = (size: number) => line.repeat(Math.ceil(size / line.length)).slice(0, size);

for (const [file, size] of [
  ['1k.txt', 1024],
  ['100k.txt', 100 * 1024],
] as const)
  await Bun.write(`${STATIC_DIR}/${file}`, text(size));

// The upload scenario's multipart body: a text field and a 100 KiB file.
const part = (headers: string, body: string) =>
  `--${UPLOAD_BOUNDARY}\r\n${headers}\r\n\r\n${body}\r\n`;

await Bun.write(
  UPLOAD_FILE,
  part('Content-Disposition: form-data; name="name"', 'report') +
    part(
      'Content-Disposition: form-data; name="file"; filename="report.txt"\r\nContent-Type: text/plain',
      text(100 * 1024),
    ) +
    `--${UPLOAD_BOUNDARY}--\r\n`,
);

const build = (entries: string[], outdir: string) =>
  $`bun build ${entries} --target=node --packages=external --outdir=${outdir}`
    .cwd(import.meta.dir)
    .quiet();
const only = process.argv[2]?.split(',');
const wantsNest = !only || only.some((o) => o.startsWith('nest') || 'nest'.startsWith(o));

if (wantsNest) {
  if (SUITE === 'core') await build(['servers/nest/main.ts'], 'servers/nest/dist');
  else
    await build(
      ['servers/features/nest/main.ts', 'servers/features/nest/tracing.ts'],
      'servers/features/nest/dist',
    );
}

type Row = {
  server: string;
  scenario: string;
  rps: number;
  p50: number;
  p99: number;
  errors: number;
};
const passes: Row[][] = [];
const failed: Array<{ run: number; server: string; scenario?: string; error: string }> = [];
const skipped: Array<{ server: string; scenario: string; reason: string }> = [];

const reasonSkipped = (server: string, s: Scenario) => {
  if (s.only && !s.only.some((o) => server.startsWith(o))) return s.skipNote ?? 'unsupported';

  const na = Object.entries(s.na ?? {}).find(([prefix]) => server.startsWith(prefix));

  return na?.[1];
};

const groups = [...new Set(scenarios.map((s) => s.group ?? 'core'))];

console.log(
  `suite ${SUITE} · load generator: ${oha ? 'oha' : `built-in (${CLIENTS} procs × ${CONNS} conns)`} · ${SECONDS}s per scenario · ${RUNS} run(s)\n`,
);

const lineup = Object.entries(servers).flatMap(([name, entry]) => {
  const cfg = SUITE === 'features' ? entry.features : entry.core;

  return cfg && !(only && !only.some((o) => name.startsWith(o))) ? [{ name, cfg }] : [];
});

requireLineup(lineup, only);

/**
 * Each pass goes group by group, every server in turn on a group before the next group, so
 * the servers' numbers for a scenario are taken minutes apart rather than a whole pass apart;
 * pass k starts at the k-th server, so none is always first (or last) in a group.
 */
for (let pass = 1; pass <= RUNS; pass++) {
  if (RUNS > 1) console.log(`--- run ${pass} of ${RUNS}`);

  const rows: Row[] = [];

  passes.push(rows);
  const order = rotate(lineup, pass - 1);

  for (const group of groups) {
    const todo = scenarios.filter(
      (s) =>
        (s.group ?? 'core') === group &&
        !(only_scenarios && !only_scenarios.some((o) => s.name.includes(o))),
    );

    if (todo.length === 0) continue;

    await waitIdle(`[${group}]`);

    for (const { name, cfg } of order) await runGroup(pass, rows, name, cfg, group, todo);
  }
}

/** One server on one group's scenarios, in a fresh server process. */
async function runGroup(
  pass: number,
  rows: Row[],
  name: string,
  cfg: Cmd,
  group: string,
  todo: Scenario[],
) {
  for (const s of todo) {
    const reason = reasonSkipped(name, s);

    if (reason === undefined) continue;

    if (pass === 1) skipped.push({ server: name, scenario: s.name, reason });

    console.log(`${name.padEnd(24)} ${s.name.padEnd(34)}   n/a (${reason})`);
  }

  const run = todo.filter((s) => reasonSkipped(name, s) === undefined);

  if (run.length === 0) return;

  await quiet(`${name} [${group}]`);

  try {
    await assertPortFree(`${BASE}/health`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    console.error(`${name} [${group}]: FAILED: ${message}`);

    for (const s of run) failed.push({ run: pass, server: name, scenario: s.name, error: message });

    return;
  }

  const proc = Bun.spawn(cfg.cmd, {
    cwd: cfg.cwd,
    env: {
      ...process.env,
      ...cfg.env,
      PORT: String(PORT),
      NODE_ENV: 'production',
      BENCH_GROUP: group,
      STATIC_DIR,
    },
    stdout: 'ignore',
    stderr: 'inherit',
  });
  let next = 0; // index of the scenario in progress, so a failure can name what it left unmeasured

  try {
    await Promise.race([
      waitUp(`${BASE}/health`),
      proc.exited.then((code) =>
        Promise.reject(new Error(`server exited (${code}) before answering /health`)),
      ),
    ]);

    for (; next < run.length; next++) {
      const s = run[next]!;
      const extra = (await s.setup?.(BASE)) ?? {};

      await check(BASE, name, s, extra);
      await measure(BASE, s, 1, extra); // warm-up (JIT)
      const r = await awake(() => measure(BASE, s, SECONDS, extra));

      assertAlive(proc, name);
      rows.push({ server: name, scenario: s.name, ...r });
      console.log(
        `${name.padEnd(24)} ${s.name.padEnd(34)} ${Math.round(r.rps).toLocaleString().padStart(9)} req/s  p50 ${r.p50.toFixed(2)}ms  p99 ${r.p99.toFixed(2)}ms${r.errors ? `  errors ${r.errors}` : ''}`,
      );
    }
  } catch (error) {
    // One broken server (or a parity mismatch) shouldn't discard the rows already measured.
    const message = error instanceof Error ? error.message : String(error);

    console.error(`${name} [${group}]: FAILED: ${message}`);

    for (const [i, s] of run.entries()) {
      if (i < next) continue;

      failed.push({
        run: pass,
        server: name,
        scenario: s.name,
        error: i === next ? message : `not measured: an earlier scenario in '${group}' failed`,
      });
    }
  } finally {
    proc.kill();
    await proc.exited;
  }
}

// Median req/s per row over the runs (latencies and errors from the median run); the noisy
// cells are listed and counted.
const rows = aggregate(passes.flat());

reportNoisy(rows);

const file = resultsFile(
  process.env.RESULTS ?? `${import.meta.dir}/results${SUITE === 'core' ? '' : `-${SUITE}`}.json`,
  {
    filtered: only !== undefined || only_scenarios !== undefined,
    rows: rows.length,
    failed: failed.length,
  },
);

await Bun.write(
  file,
  JSON.stringify(
    {
      date: new Date().toISOString(),
      suite: SUITE,
      bun: Bun.version,
      node: (await $`node --version`.nothrow().text()).trim() || null,
      loadgen: oha ? 'oha' : 'builtin',
      settings: { seconds: SECONDS, clients: CLIENTS, conns: CONNS, runs: RUNS },
      aggregation: 'median req/s of the runs per row',
      rows,
      failed,
      skipped,
    },
    null,
    2,
  ),
);

if (failed.length > 0) process.exitCode = 1;

if (file.endsWith('.partial.json'))
  console.error(`results in ${file} (filtered, empty or failed run)`);
