import { $ } from 'bun';

type Scenario = { name: string; method: 'GET' | 'POST'; path: string; body?: string };
const scenarios: Scenario[] = [
  { name: 'GET /health (text)', method: 'GET', path: '/health' },
  { name: 'GET /users/:id (json)', method: 'GET', path: '/users/42' },
  { name: 'POST /users (zod)', method: 'POST', path: '/users', body: JSON.stringify({ name: 'Ada', email: 'ada@example.com', age: 36 }) },
];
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

async function measure(s: Scenario, seconds: number) {
  const url = `http://127.0.0.1:${PORT}${s.path}`;
  if (oha) {
    const args = ['-z', `${seconds}s`, '-c', String(CLIENTS * CONNS), '--no-tui', '--output-format', 'json', '-m', s.method];
    if (s.body) args.push('-d', s.body, '-T', 'application/json');
    const out = JSON.parse(await $`${oha} ${args} ${url}`.text());
    return { rps: out.summary.requestsPerSec as number, p50: out.latencyPercentiles.p50 * 1000, p99: out.latencyPercentiles.p99 * 1000, errors: 0 };
  }
  const procs = Array.from({ length: CLIENTS }, () =>
    Bun.spawn(['bun', `${import.meta.dir}/load.ts`, url, s.method, s.body ?? '', String(CONNS), String(seconds)], { stdout: 'pipe' }),
  );
  const results = await Promise.all(procs.map(async (p) => JSON.parse(await new Response(p.stdout).text()) as { ok: number; bad: number; sample: number[] }));
  const total = results.reduce((a, r) => a + r.ok, 0);
  const errors = results.reduce((a, r) => a + r.bad, 0);
  const lat = results.flatMap((r) => r.sample).sort((a, b) => a - b);
  const pct = (p: number) => lat[Math.min(lat.length - 1, Math.floor(lat.length * p))] ?? 0;
  return { rps: total / seconds, p50: pct(0.5), p99: pct(0.99), errors };
}

await $`bun build servers/nest/main.ts --target=node --packages=external --outdir=servers/nest/dist`.cwd(import.meta.dir).quiet();

const rows: Array<{ server: string; scenario: string; rps: number; p50: number; p99: number; errors: number }> = [];
console.log(`load generator: ${oha ? 'oha' : `built-in (${CLIENTS} procs × ${CONNS} conns)`} · ${SECONDS}s per scenario\n`);

for (const [name, cfg] of Object.entries(servers)) {
  if (only && !only.some((o) => name.startsWith(o))) continue;
  const proc = Bun.spawn(cfg.cmd, { cwd: cfg.cwd, env: { ...process.env, ...cfg.env, PORT: String(PORT), NODE_ENV: 'production' }, stdout: 'ignore', stderr: 'inherit' });
  try {
    await waitUp(`http://127.0.0.1:${PORT}/health`);
    for (const s of scenarios) {
      await measure(s, 1); // warm-up (JIT)
      const r = await measure(s, SECONDS);
      rows.push({ server: name, scenario: s.name, ...r });
      console.log(`${name.padEnd(24)} ${s.name.padEnd(24)} ${Math.round(r.rps).toLocaleString().padStart(9)} req/s  p50 ${r.p50.toFixed(2)}ms  p99 ${r.p99.toFixed(2)}ms${r.errors ? `  errors ${r.errors}` : ''}`);
    }
  } finally {
    proc.kill();
    await proc.exited;
  }
}

await Bun.write(`${import.meta.dir}/results.json`, JSON.stringify({ date: new Date().toISOString(), bun: Bun.version, loadgen: oha ? 'oha' : 'builtin', rows }, null, 2));
