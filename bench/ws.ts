/**
 * WebSocket echo: round trips per second and RTT, a closed loop per connection (send one
 * message, wait for its reply, send the next). Servers run one at a time; each is checked to
 * echo `{"event":"echo","data":{...}}` before it is timed.
 *
 *   cd bench && bun ws.ts [server,...]
 *
 * WS_PROCS (4) client processes × WS_CONNS (16) connections each for the loaded row, plus a
 * row with a single connection (pure round-trip latency). SECONDS (5) per measurement after a
 * 1 s warm-up, RUNS (1) passes, median per cell, written to results-ws.json.
 */
import { $ } from 'bun';
import { io } from 'socket.io-client';
import { aggregate, reportNoisy, rotate, waitUp } from './http/harness';
import { assertAlive, assertPortFree, requireLineup, resultsFile } from './http/guards';
import { awake, waitIdle } from './http/idle';

const SECONDS = Number(process.env.SECONDS ?? 5);
const RUNS = Math.max(1, Math.floor(Number(process.env.RUNS ?? 1)) || 1);
const PROCS = Number(process.env.WS_PROCS ?? 4);
const CONNS = Number(process.env.WS_CONNS ?? 16);
const PORT = Number(process.env.WS_PORT ?? 4400);
const DIR = import.meta.dir;
const NEST = `${DIR}/servers/ws/nest`;

type Protocol = 'ws' | 'socketio';
type Server = { cmd: string[]; cwd: string; env?: Record<string, string>; protocol: Protocol };
const nest = (runtime: 'bun' | 'node', ws: Protocol): Server => ({
  cmd: runtime === 'bun' ? ['bun', 'main.ts'] : ['node', 'dist/main.js'],
  cwd: NEST,
  env: { WS: ws },
  protocol: ws,
});
const servers: Record<string, Server> = {
  bunavel: { cmd: ['bun', 'servers/ws/bunavel.ts'], cwd: DIR, protocol: 'ws' },
  elysia: { cmd: ['bun', 'servers/ws/elysia.ts'], cwd: DIR, protocol: 'ws' },
  hono: { cmd: ['bun', 'servers/ws/hono.ts'], cwd: DIR, protocol: 'ws' },
  'nest:ws @bun': nest('bun', 'ws'),
  'nest:ws @node': nest('node', 'ws'),
  'nest:socket.io @bun': nest('bun', 'socketio'),
  'nest:socket.io @node': nest('node', 'socketio'),
};
const scenarios = [
  { name: `echo, ${PROCS * CONNS} connections`, procs: PROCS, conns: CONNS },
  { name: 'echo, 1 connection', procs: 1, conns: 1 },
];

const MESSAGE = JSON.stringify({ event: 'echo', data: { id: 42, text: 'hello' } });
const urlOf = (p: Protocol) =>
  p === 'ws' ? `ws://127.0.0.1:${PORT}/ws` : `http://127.0.0.1:${PORT}`;

/** One echo, with the reply compared to what every JSON server must send back. */
async function check(server: string, protocol: Protocol) {
  if (protocol === 'socketio') {
    // No reconnection: a server that never answers must fail the check, not keep it retrying.
    const socket = io(urlOf(protocol), {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    });
    let ack: unknown;

    try {
      ack = await socket.timeout(2000).emitWithAck('echo', { id: 42, text: 'hello' });
    } finally {
      socket.disconnect();
    }

    if (JSON.stringify(ack) !== JSON.stringify({ id: 42, text: 'hello' }))
      throw new Error(`${server}: ack was ${JSON.stringify(ack)}`);

    return;
  }

  const ws = new WebSocket(urlOf(protocol));
  let timer: Timer | undefined;
  const reply = await new Promise<string>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('no reply within 2 s')), 2000);
    ws.onopen = () => ws.send(MESSAGE);
    ws.onerror = (e) => reject(new Error(`connection failed: ${(e as ErrorEvent).message}`));
    ws.onmessage = (e) => resolve(String(e.data));
  }).finally(() => {
    clearTimeout(timer);
    ws.close();
  });

  if (reply !== MESSAGE) throw new Error(`${server}: reply was ${reply}, expected ${MESSAGE}`);
}

async function measure(
  protocol: Protocol,
  procs: number,
  conns: number,
  seconds: number,
  warmup: number,
) {
  const children = Array.from({ length: procs }, () =>
    Bun.spawn(
      [
        'bun',
        `${DIR}/ws-client.ts`,
        urlOf(protocol),
        protocol,
        String(conns),
        String(seconds),
        String(warmup),
      ],
      { stdout: 'pipe', stderr: 'inherit' },
    ),
  );
  // A client that outlives its run (it hung connecting, or its watchdog didn't free it) is
  // killed, and the row fails rather than the phase waiting forever.
  const limit = setTimeout(
    () => {
      for (const p of children) p.kill();
    },
    (warmup + seconds) * 1000 + 15_000,
  );

  type Result = { ok: number; bad: number; stalled: number; sample: number[] };
  const results = await Promise.all(
    children.map(async (p) => {
      const text = await new Response(p.stdout).text();

      if (!text.trim()) throw new Error(`a ws client gave no result (exit ${await p.exited})`);

      return JSON.parse(text) as Result;
    }),
  ).finally(() => clearTimeout(limit));
  const stalled = results.reduce((a, r) => a + r.stalled, 0);

  if (stalled > 0) throw new Error(`${stalled} connections got no reply by the deadline`);

  const lat = results.flatMap((r) => r.sample).sort((a, b) => a - b);
  const pct = (p: number) => lat[Math.min(lat.length - 1, Math.floor(lat.length * p))] ?? 0;

  return {
    rps: results.reduce((a, r) => a + r.ok, 0) / seconds,
    p50: pct(0.5),
    p99: pct(0.99),
    errors: results.reduce((a, r) => a + r.bad, 0),
  };
}

await $`bun build servers/ws/nest/main.ts --target=node --packages=external --outdir=servers/ws/nest/dist`
  .cwd(DIR)
  .quiet();

type Row = {
  server: string;
  scenario: string;
  rps: number;
  p50: number;
  p99: number;
  errors: number;
};
const only = process.argv[2]?.split(',');
const rows: Row[] = [];
const failed: Array<{ run: number; server: string; error: string }> = [];

console.log(`WebSocket echo · ${SECONDS}s per row after 1 s warm-up · ${RUNS} run(s)\n`);
const lineup = Object.entries(servers).filter(
  ([name]) => !only || only.some((o) => name.startsWith(o)),
);

requireLineup(lineup, only);

// Pass k starts at the k-th server, so a drift of the machine during a pass doesn't always
// land on the same servers.
for (let pass = 1; pass <= RUNS; pass++) {
  if (RUNS > 1) console.log(`--- run ${pass} of ${RUNS}`);

  for (const [name, cfg] of rotate(lineup, pass - 1)) {
    await waitIdle(name);

    try {
      await assertPortFree(`http://127.0.0.1:${PORT}/health`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      console.error(`${name}: FAILED: ${message}`);
      failed.push({ run: pass, server: name, error: message });
      continue;
    }

    const proc = Bun.spawn(cfg.cmd, {
      cwd: cfg.cwd,
      env: { ...process.env, ...cfg.env, PORT: String(PORT), NODE_ENV: 'production' },
      stdout: 'ignore',
      stderr: 'inherit',
    });

    try {
      await waitUp(`http://127.0.0.1:${PORT}/health`);
      await check(name, cfg.protocol);

      for (const s of scenarios) {
        const r = await awake(() => measure(cfg.protocol, s.procs, s.conns, SECONDS, 1));

        assertAlive(proc, name);
        rows.push({ server: name, scenario: s.name, ...r });
        console.log(
          `${name.padEnd(22)} ${s.name.padEnd(24)} ${Math.round(r.rps).toLocaleString().padStart(9)} msg/s  p50 ${r.p50.toFixed(3)}ms  p99 ${r.p99.toFixed(3)}ms${r.errors ? `  errors ${r.errors}` : ''}`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      console.error(`${name}: FAILED: ${message}`);
      failed.push({ run: pass, server: name, error: message });
    } finally {
      proc.kill();
      await proc.exited;
    }
  }
}

const out = aggregate(rows);

reportNoisy(out);
const file = resultsFile(process.env.RESULTS ?? `${DIR}/results-ws.json`, {
  filtered: only !== undefined,
  rows: out.length,
  failed: failed.length,
});

if (file.endsWith('.partial.json'))
  console.error(`results in ${file} (filtered, empty or failed run)`);

await Bun.write(
  file,
  JSON.stringify(
    {
      date: new Date().toISOString(),
      bun: Bun.version,
      node: (await $`node --version`.nothrow().text()).trim() || null,
      settings: { seconds: SECONDS, procs: PROCS, conns: CONNS, runs: RUNS },
      aggregation: 'median msgs/s of the runs per row (rps = round trips per second)',
      rows: out,
      failed,
    },
    null,
    2,
  ),
);
// Exit even if a client library left a timer or socket behind.
process.exit(failed.length > 0 ? 1 : 0);
