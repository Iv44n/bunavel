import { $ } from 'bun';

type Scenario = {
  name: string;
  method: 'GET' | 'POST';
  path: string;
  body?: string;
  headers?: Record<string, string>;
  expect: number;
  /**
   * Scenarios with a group run against a separate server process started with
   * BENCH_GROUP=<group>, so their extra setup (global middleware, static dirs, a throttler)
   * never touches the core scenarios' numbers.
   */
  group?: string;
  /** Response headers every server must send, with these exact values. */
  expectHeaders?: Record<string, string>;
  /** Response headers that must be present (values differ per server, e.g. random ids). */
  present?: string[];
  /**
   * A rate-limited route: two more requests must show the remaining count going down
   * (`RateLimit-Remaining` or `X-RateLimit-Remaining`), so a limiter that isn't counting fails.
   */
  counting?: boolean;
  /** Servers (name prefixes) that run this scenario; the rest are skipped with `skipNote`. */
  only?: string[];
  skipNote?: string;
};
const auth = { authorization: 'Bearer t1' };
const scenarios: Scenario[] = [
  { name: 'GET /health (text)', method: 'GET', path: '/health', expect: 200 },
  { name: 'GET /users/:id (json)', method: 'GET', path: '/users/42', expect: 200 },
  {
    name: 'POST /users (zod)',
    method: 'POST',
    path: '/users',
    body: JSON.stringify({ name: 'Ada', email: 'ada@example.com', age: 36 }),
    expect: 201,
  },
  // Feature scenarios: what a real Nest app runs per request.
  { name: 'GET /me (guard+intercept)', method: 'GET', path: '/me', headers: auth, expect: 200 },
  {
    name: 'GET /projects/:id (policy)',
    method: 'GET',
    path: '/projects/7',
    headers: auth,
    expect: 200,
  },
  {
    name: 'POST /orders (full stack)',
    method: 'POST',
    path: '/orders?dryRun=false',
    headers: auth,
    body: JSON.stringify({ sku: 'sku-1', qty: 2 }),
    expect: 201,
  },
  { name: 'GET /boom (filter → 422)', method: 'GET', path: '/boom', expect: 422 },
  // Newer feature scenarios, each in its own server process (see `group`).
  {
    name: 'GET /mw (2 middleware)',
    method: 'GET',
    path: '/mw',
    expect: 200,
    group: 'middleware',
    expectHeaders: { 'x-global': '1', 'x-scoped': '1' },
  },
  {
    name: 'GET static 1 KB',
    method: 'GET',
    path: '/static/1k.txt',
    expect: 200,
    group: 'static',
  },
  {
    name: 'GET static 100 KB',
    method: 'GET',
    path: '/static/100k.txt',
    expect: 200,
    group: 'static',
  },
  {
    name: 'GET /limited (req-id+throttle)',
    method: 'GET',
    path: '/limited',
    expect: 200,
    group: 'limit',
    present: ['x-request-id'],
    counting: true,
  },
  {
    name: 'GET /scoped (Scope.REQUEST)',
    method: 'GET',
    path: '/scoped',
    headers: { 'x-tenant': 'acme' },
    expect: 200,
    group: 'scoped',
    only: ['bunavel', 'nest'],
    skipNote: 'no DI container with request scopes',
  },
];
const only_scenarios = process.env.SCENARIOS?.split(',');
const NEST = `${import.meta.dir}/servers/nest`;
const servers: Record<string, { cmd: string[]; cwd: string; env?: Record<string, string> }> = {
  'raw Bun.serve': { cmd: ['bun', 'servers/raw.ts'], cwd: import.meta.dir },
  bunavel: { cmd: ['bun', 'servers/bunavel.ts'], cwd: import.meta.dir },
  elysia: { cmd: ['bun', 'servers/elysia.ts'], cwd: import.meta.dir },
  hono: { cmd: ['bun', 'servers/hono.ts'], cwd: import.meta.dir },
  'nest:node-adapter @bun': { cmd: ['bun', 'main.ts'], cwd: NEST, env: { ADAPTER: 'node' } },
  'nest:node-adapter @node': { cmd: ['node', 'dist/main.js'], cwd: NEST, env: { ADAPTER: 'node' } },
  'nest:fastify @bun': { cmd: ['bun', 'main.ts'], cwd: NEST, env: { ADAPTER: 'fastify' } },
  'nest:fastify @node': { cmd: ['node', 'dist/main.js'], cwd: NEST, env: { ADAPTER: 'fastify' } },
  'nest:express @bun': { cmd: ['bun', 'main.ts'], cwd: NEST, env: { ADAPTER: 'express' } },
  'nest:express @node': { cmd: ['node', 'dist/main.js'], cwd: NEST, env: { ADAPTER: 'express' } },
};

const only = process.argv[2]?.split(',');
const SECONDS = Number(process.env.SECONDS ?? 5);
/** Full passes over the matrix; results.json gets the median req/s per row. */
const RUNS = Math.max(1, Math.floor(Number(process.env.RUNS ?? 1)) || 1);
const CLIENTS = Number(process.env.CLIENTS ?? 4);
const CONNS = Number(process.env.CONNS ?? 32); // per client process
const PORT = 4100;
const oha = Bun.which('oha');

async function waitUp(url: string) {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await Bun.sleep(100);
  }
  throw new Error(`server at ${url} never came up`);
}

/**
 * Every server must answer each scenario's happy path identically (status, JSON body, version
 * header, full cookie, plus `expectHeaders` checked against literal values) before it is timed. Error paths are not compared: e.g. Elysia validates
 * before its auth hook runs, so an unauthenticated bad body gets 422 there and 401 elsewhere.
 * Each server is written the way its users would write it, so the work isn't byte-identical:
 * every framework except raw Bun.serve runs a reusable policy layer resolved once per route
 * (bunavel @Policy/@Can, Elysia `can` macro, Hono `can()` middleware, Nest SetMetadata +
 * Reflector guard) and looks the project up twice; raw checks inline. Raw and Nest write the
 * Set-Cookie header literally.
 */
const reference = new Map<string, string>();
async function check(server: string, s: Scenario) {
  const res = await fetch(`http://127.0.0.1:${PORT}${s.path}`, {
    method: s.method,
    body: s.body,
    headers: { ...s.headers, ...(s.body && { 'content-type': 'application/json' }) },
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {}
  for (const h of s.present ?? [])
    if (!res.headers.get(h)) throw new Error(`${server} ${s.name}: no ${h} header`);
  for (const [h, value] of Object.entries(s.expectHeaders ?? {}))
    if (res.headers.get(h) !== value)
      throw new Error(`${server} ${s.name}: ${h} is ${res.headers.get(h)}, expected ${value}`);
  if (s.counting) {
    const remaining = async () => {
      const r = await fetch(`http://127.0.0.1:${PORT}${s.path}`, { headers: s.headers });
      await r.arrayBuffer();
      const v = r.headers.get('ratelimit-remaining') ?? r.headers.get('x-ratelimit-remaining');
      return v === null ? NaN : Number(v);
    };
    const [a, b] = [await remaining(), await remaining()];
    if (!(b < a))
      throw new Error(`${server} ${s.name}: rate limit isn't counting (remaining ${a} then ${b})`);
  }
  const shape = JSON.stringify({
    status: res.status,
    body,
    version: res.headers.get('x-api-version'),
    // Full cookie, attributes compared order- and case-insensitively (frameworks order them differently).
    cookie:
      res.headers
        .get('set-cookie')
        ?.split(';')
        .map((part) => part.trim().toLowerCase())
        .sort()
        .join('; ') ?? null,
  });
  if (res.status !== s.expect)
    throw new Error(`${server} ${s.name}: expected ${s.expect}, got ${res.status}: ${text}`);
  const ref = reference.get(s.name);
  if (ref === undefined) reference.set(s.name, shape);
  else if (ref !== shape)
    throw new Error(
      `${server} ${s.name}: response differs\n  expected ${ref}\n  got      ${shape}`,
    );
}

async function measure(s: Scenario, seconds: number) {
  const url = `http://127.0.0.1:${PORT}${s.path}`;
  if (oha) {
    const args = [
      '-z',
      `${seconds}s`,
      '-c',
      String(CLIENTS * CONNS),
      '--no-tui',
      '--output-format',
      'json',
      '-m',
      s.method,
    ];
    if (s.body) args.push('-d', s.body, '-T', 'application/json');
    for (const [k, v] of Object.entries(s.headers ?? {})) args.push('-H', `${k}: ${v}`);
    const out = JSON.parse(await $`${oha} ${args} ${url}`.text());
    // Responses with a status other than the scenario's expected one count as errors.
    // Only expected-status responses count toward req/s (as in the built-in generator); wrong
    // statuses and connection errors/timeouts (errorDistribution) are reported as errors.
    const codes = (out.statusCodeDistribution ?? {}) as Record<string, number>;
    // "aborted due to deadline" is oha cancelling in-flight requests when -z runs out, not a failure.
    const failures = Object.entries((out.errorDistribution ?? {}) as Record<string, number>)
      .filter(([kind]) => kind !== 'aborted due to deadline')
      .reduce((n, [, count]) => n + count, 0);
    const good = codes[String(s.expect)] ?? 0;
    const wrong = Object.entries(codes).reduce(
      (n, [code, count]) => (Number(code) === s.expect ? n : n + count),
      0,
    );
    const elapsed = (out.summary.total as number) || seconds;
    return {
      rps: good / elapsed,
      p50: out.latencyPercentiles.p50 * 1000,
      p99: out.latencyPercentiles.p99 * 1000,
      errors: wrong + failures,
    };
  }
  const procs = Array.from({ length: CLIENTS }, () =>
    Bun.spawn(
      [
        'bun',
        `${import.meta.dir}/load.ts`,
        url,
        s.method,
        s.body ?? '',
        String(CONNS),
        String(seconds),
        JSON.stringify(s.headers ?? {}),
        String(s.expect),
      ],
      { stdout: 'pipe' },
    ),
  );
  const results = await Promise.all(
    procs.map(
      async (p) =>
        JSON.parse(await new Response(p.stdout).text()) as {
          ok: number;
          bad: number;
          sample: number[];
        },
    ),
  );
  const total = results.reduce((a, r) => a + r.ok, 0);
  const errors = results.reduce((a, r) => a + r.bad, 0);
  const lat = results.flatMap((r) => r.sample).sort((a, b) => a - b);
  const pct = (p: number) => lat[Math.min(lat.length - 1, Math.floor(lat.length * p))] ?? 0;
  return { rps: total / seconds, p50: pct(0.5), p99: pct(0.99), errors };
}

// Static files for the 'static' group: deterministic text, exactly 1 KiB and 100 KiB.
const STATIC_DIR = `${import.meta.dir}/public`;
const line =
  'The quick brown fox jumps over the lazy dog. 0123456789 abcdefghijklmnopqrstuvwxyz!\n';
for (const [file, size] of [
  ['1k.txt', 1024],
  ['100k.txt', 100 * 1024],
] as const)
  await Bun.write(
    `${STATIC_DIR}/${file}`,
    line.repeat(Math.ceil(size / line.length)).slice(0, size),
  );

await $`bun build servers/nest/main.ts --target=node --packages=external --outdir=servers/nest/dist`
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
const skipped: Array<{ server: string; scenario: string; reason: string }> = [];
const supports = (server: string, s: Scenario) =>
  !s.only || s.only.some((o) => server.startsWith(o));
const groups = [...new Set(scenarios.map((s) => s.group ?? 'core'))];
console.log(
  `load generator: ${oha ? 'oha' : `built-in (${CLIENTS} procs × ${CONNS} conns)`} · ${SECONDS}s per scenario · ${RUNS} run(s)\n`,
);

for (let pass = 1; pass <= RUNS; pass++) {
  if (RUNS > 1) console.log(`--- run ${pass} of ${RUNS}`);
  const rows: Row[] = [];
  passes.push(rows);
  for (const [name, cfg] of Object.entries(servers)) {
    if (only && !only.some((o) => name.startsWith(o))) continue;
    for (const group of groups) {
      const todo = scenarios.filter(
        (s) =>
          (s.group ?? 'core') === group &&
          !(only_scenarios && !only_scenarios.some((o) => s.name.includes(o))),
      );
      for (const s of todo.filter((t) => !supports(name, t))) {
        if (pass === 1)
          skipped.push({ server: name, scenario: s.name, reason: s.skipNote ?? 'unsupported' });
        console.log(`${name.padEnd(24)} ${s.name.padEnd(30)}   skipped (${s.skipNote})`);
      }
      const run = todo.filter((s) => supports(name, s));
      if (run.length === 0) continue;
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
        await waitUp(`http://127.0.0.1:${PORT}/health`);
        for (; next < run.length; next++) {
          const s = run[next]!;
          await check(name, s);
          await measure(s, 1); // warm-up (JIT)
          const r = await measure(s, SECONDS);
          rows.push({ server: name, scenario: s.name, ...r });
          console.log(
            `${name.padEnd(24)} ${s.name.padEnd(30)} ${Math.round(r.rps).toLocaleString().padStart(9)} req/s  p50 ${r.p50.toFixed(2)}ms  p99 ${r.p99.toFixed(2)}ms${r.errors ? `  errors ${r.errors}` : ''}`,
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
  }
}

// Median req/s per row over the runs (latencies and errors from the median run). A cell whose
// runs differ by more than 10% is listed; re-run that server (`RUNS=3 bun run.ts <server>`)
// and take its median by hand.
const median = (xs: number[]) => {
  const v = [...xs].sort((a, b) => a - b);
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
};
const byCell = new Map<string, Row[]>();
for (const r of passes.flat()) {
  const key = `${r.server}\u0000${r.scenario}`;
  byCell.set(key, [...(byCell.get(key) ?? []), r]);
}
const rows = [...byCell.values()].map((cell) => {
  const rps = median(cell.map((r) => r.rps));
  const closest = cell.reduce((a, b) => (Math.abs(b.rps - rps) < Math.abs(a.rps - rps) ? b : a));
  return { ...closest, rps, runs: cell.map((r) => Math.round(r.rps)) };
});
if (RUNS > 1) {
  const noisy = rows.filter((r) => Math.max(...r.runs) > 1.1 * Math.min(...r.runs));
  if (noisy.length > 0) console.log('\nruns differ by more than 10%:');
  for (const r of noisy) console.log(`  ${r.server} · ${r.scenario}: ${r.runs.join(', ')} req/s`);
}

await Bun.write(
  `${import.meta.dir}/results.json`,
  JSON.stringify(
    {
      date: new Date().toISOString(),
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
