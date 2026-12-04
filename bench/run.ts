import { $ } from 'bun';

type Scenario = {
  name: string;
  method: 'GET' | 'POST';
  path: string;
  body?: string;
  headers?: Record<string, string>;
  expect: number;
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
 * header, full cookie) before it is timed. Error paths are not compared: e.g. Elysia validates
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

await $`bun build servers/nest/main.ts --target=node --packages=external --outdir=servers/nest/dist`
  .cwd(import.meta.dir)
  .quiet();

const rows: Array<{
  server: string;
  scenario: string;
  rps: number;
  p50: number;
  p99: number;
  errors: number;
}> = [];
const failed: Array<{ server: string; error: string }> = [];
console.log(
  `load generator: ${oha ? 'oha' : `built-in (${CLIENTS} procs × ${CONNS} conns)`} · ${SECONDS}s per scenario\n`,
);

for (const [name, cfg] of Object.entries(servers)) {
  if (only && !only.some((o) => name.startsWith(o))) continue;
  const proc = Bun.spawn(cfg.cmd, {
    cwd: cfg.cwd,
    env: { ...process.env, ...cfg.env, PORT: String(PORT), NODE_ENV: 'production' },
    stdout: 'ignore',
    stderr: 'inherit',
  });
  try {
    await waitUp(`http://127.0.0.1:${PORT}/health`);
    for (const s of scenarios) {
      if (only_scenarios && !only_scenarios.some((o) => s.name.includes(o))) continue;
      await check(name, s);
      await measure(s, 1); // warm-up (JIT)
      const r = await measure(s, SECONDS);
      rows.push({ server: name, scenario: s.name, ...r });
      console.log(
        `${name.padEnd(24)} ${s.name.padEnd(28)} ${Math.round(r.rps).toLocaleString().padStart(9)} req/s  p50 ${r.p50.toFixed(2)}ms  p99 ${r.p99.toFixed(2)}ms${r.errors ? `  errors ${r.errors}` : ''}`,
      );
    }
  } catch (error) {
    // One broken server (or a parity mismatch) shouldn't discard the rows already measured.
    const message = error instanceof Error ? error.message : String(error);
    failed.push({ server: name, error: message });
    console.error(`${name}: FAILED: ${message}`);
  } finally {
    proc.kill();
    await proc.exited;
  }
}

await Bun.write(
  `${import.meta.dir}/results.json`,
  JSON.stringify(
    {
      date: new Date().toISOString(),
      bun: Bun.version,
      loadgen: oha ? 'oha' : 'builtin',
      rows,
      failed,
    },
    null,
    2,
  ),
);
if (failed.length > 0) process.exitCode = 1;
