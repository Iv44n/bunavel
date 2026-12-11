import { $ } from 'bun';
import { existsSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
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
import { awake, waitIdle } from './http/idle';

/**
 * GraphQL over HTTP: a one-field query and a query with a nested field resolver, POSTed as
 * JSON to /graphql. Every server must return the same data before it is timed.
 *
 *   bun graphql.ts [server,...]     # RUNS=3 SECONDS=5; results-graphql.json
 *
 * bunavel serves graphql-js 17 on its own routes; Hono and Elysia use GraphQL Yoga (schema
 * first); Nest uses @nestjs/graphql code-first with Apollo (Express or Fastify) or Mercurius.
 */
const NESTED = '{ user(id: "1") { id name posts { id title } } }';
const scenarios: Scenario[] = [
  {
    name: 'query { hello }',
    method: 'POST',
    path: '/graphql',
    body: JSON.stringify({ query: '{ hello }' }),
    expect: 200,
  },
  {
    name: 'query user { posts } (nested)',
    method: 'POST',
    path: '/graphql',
    body: JSON.stringify({ query: NESTED }),
    expect: 200,
  },
];

const NEST = `${import.meta.dir}/servers/graphql/nest`;

type Cmd = { cmd: string[]; cwd: string; env?: Record<string, string> };
const nest = (runtime: 'bun' | 'node', driver: string): Cmd => ({
  cmd: runtime === 'bun' ? ['bun', 'main.ts'] : ['node', 'dist/main.js'],
  cwd: NEST,
  env: { DRIVER: driver },
});
const bunServer = (file: string): Cmd => ({
  cmd: ['bun', `servers/graphql/${file}.ts`],
  cwd: import.meta.dir,
});
const servers: Record<string, Cmd> = {
  bunavel: bunServer('bunavel'),
  'elysia (yoga)': bunServer('elysia'),
  'hono (yoga)': bunServer('hono'),
  'nest:apollo-express @bun': nest('bun', 'apollo-express'),
  'nest:apollo-express @node': nest('node', 'apollo-express'),
  'nest:apollo-fastify @bun': nest('bun', 'apollo-fastify'),
  'nest:apollo-fastify @node': nest('node', 'apollo-fastify'),
  'nest:mercurius @bun': nest('bun', 'mercurius'),
  'nest:mercurius @node': nest('node', 'mercurius'),
};

const only = process.argv[2]?.split(',');
const SECONDS = Number(process.env.SECONDS ?? 5);
const RUNS = Math.max(1, Math.floor(Number(process.env.RUNS ?? 1)) || 1);
const PORT = Number(process.env.BENCH_PORT ?? 4300); // apart from run.ts (4100)
const BASE = `http://127.0.0.1:${PORT}`;

await $`bun build servers/graphql/nest/main.ts --target=node --packages=external --outdir=servers/graphql/nest/dist`
  .cwd(import.meta.dir)
  .quiet();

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

console.log(
  `graphql · load generator: ${oha ? 'oha' : `built-in (${CLIENTS} procs × ${CONNS} conns)`} · ${SECONDS}s per scenario · ${RUNS} run(s)\n`,
);

const lineup = Object.entries(servers).filter(
  ([name]) => !only || only.some((o) => name.startsWith(o)),
);

requireLineup(lineup, only);

// Pass k starts at the k-th server, so a drift of the machine during a pass doesn't always
// land on the same servers.
for (let pass = 1; pass <= RUNS; pass++) {
  if (RUNS > 1) console.log(`--- run ${pass} of ${RUNS}`);

  const rows: Row[] = [];

  passes.push(rows);

  for (const [name, cfg] of rotate(lineup, pass - 1)) {
    await waitIdle(name);

    try {
      await assertPortFree(`${BASE}/health`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      console.error(`${name}: FAILED: ${message}`);

      for (const s of scenarios)
        failed.push({ run: pass, server: name, scenario: s.name, error: message });

      continue;
    }

    const proc = Bun.spawn(cfg.cmd, {
      cwd: cfg.cwd,
      env: { ...process.env, ...cfg.env, PORT: String(PORT), NODE_ENV: 'production' },
      stdout: 'ignore',
      stderr: 'inherit',
    });
    let next = 0;

    try {
      await waitUp(`${BASE}/health`);

      for (; next < scenarios.length; next++) {
        const s = scenarios[next]!;

        await check(BASE, name, s, {});
        await measure(BASE, s, 1, {}); // warm-up (JIT)
        const r = await awake(() => measure(BASE, s, SECONDS, {}));

        assertAlive(proc, name);
        rows.push({ server: name, scenario: s.name, ...r });
        console.log(
          `${name.padEnd(26)} ${s.name.padEnd(30)} ${Math.round(r.rps).toLocaleString().padStart(9)} req/s  p50 ${r.p50.toFixed(2)}ms  p99 ${r.p99.toFixed(2)}ms${r.errors ? `  errors ${r.errors}` : ''}`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      console.error(`${name}: FAILED: ${message}`);

      for (const [i, s] of scenarios.entries())
        if (i >= next)
          failed.push({
            run: pass,
            server: name,
            scenario: s.name,
            error: i === next ? message : 'not measured',
          });
    } finally {
      proc.kill();
      await proc.exited;
    }
  }
}

// Median req/s per cell over the runs (latencies and errors from the run closest to it).
const rows = aggregate(passes.flat());

reportNoisy(rows);

/** The version of `pkg` that an import of it from `base` (a directory) loads. */
function resolvedVersion(pkg: string, base: string): string | null {
  let dir: string;

  try {
    dir = dirname(Bun.resolveSync(pkg, base));
  } catch {
    return null;
  }

  // Up from the entry file to the package's own package.json (exports may hide it).
  for (; dir !== dirname(dir); dir = dirname(dir)) {
    const file = `${dir}/package.json`;

    if (!existsSync(file)) continue;

    const json = JSON.parse(readFileSync(file, 'utf8')) as { name?: string; version?: string };

    if (json.name === pkg) return json.version ?? null;
  }

  return null;
}

const SERVERS = `${import.meta.dir}/servers/graphql`;

/** graphql-js under bunavel/graphql: it resolves graphql from the bunavel package, not bench/. */
const dirOf = (pkg: string, base: string) => {
  try {
    return dirname(Bun.resolveSync(pkg, base));
  } catch {
    return base;
  }
};

const bunavelGraphql = dirOf('bunavel/graphql', SERVERS);
const yogaDir = dirOf('graphql-yoga', SERVERS);
const nestDir = dirOf('@nestjs/graphql', NEST);
/** What each server process actually loads, resolved from its own source directory. */
const serverVersions = {
  bunavel: { graphql: resolvedVersion('graphql', bunavelGraphql) },
  'elysia (yoga)': {
    'graphql-yoga': resolvedVersion('graphql-yoga', SERVERS),
    graphql: resolvedVersion('graphql', yogaDir),
  },
  'hono (yoga)': {
    'graphql-yoga': resolvedVersion('graphql-yoga', SERVERS),
    graphql: resolvedVersion('graphql', yogaDir),
  },
  nest: {
    '@nestjs/graphql': resolvedVersion('@nestjs/graphql', NEST),
    graphql: resolvedVersion('graphql', nestDir),
  },
};

const file = resultsFile(process.env.RESULTS ?? `${import.meta.dir}/results-graphql.json`, {
  filtered: only !== undefined,
  rows: rows.length,
  failed: failed.length,
});

await Bun.write(
  file,
  JSON.stringify(
    {
      date: new Date().toISOString(),
      suite: 'graphql',
      bun: Bun.version,
      node: (await $`node --version`.nothrow().text()).trim() || null,
      versions: Object.fromEntries(
        [
          '@nestjs/graphql',
          '@nestjs/apollo',
          '@nestjs/mercurius',
          '@apollo/server',
          'mercurius',
          'graphql-yoga',
          'graphql',
        ].map((p) => [p, resolvedVersion(p, NEST)] as const),
      ),
      serverVersions,
      loadgen: oha ? 'oha' : 'builtin',
      settings: { seconds: SECONDS, clients: CLIENTS, conns: CONNS, runs: RUNS },
      aggregation: 'median req/s of the runs per row',
      rows,
      failed,
      skipped: [],
    },
    null,
    2,
  ),
);

if (failed.length > 0) process.exitCode = 1;

if (file.endsWith('.partial.json'))
  console.error(`results in ${file} (filtered, empty or failed run)`);
