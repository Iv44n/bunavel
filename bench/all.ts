/**
 * Every benchmark, one phase after another, unattended (run it under `caffeinate -i`):
 *
 *   caffeinate -i bun bench/all.ts                 # every phase
 *   caffeinate -i bun bench/all.ts features,ws     # some phases
 *
 * Phases: core, features (run.ts), graphql, ws, logger, micro (brokers in Docker for that
 * phase only). Each waits for an idle machine first (1-minute load under LOAD_MAX, default 2,
 * then CPU in use under CPU_MAX %, default 100); the phases also wait before every server, and
 * redo a measurement the machine slept through. RUNS (default 3) passes per phase, medians
 * reported. Results go to bench/results*.json, logs to bench/logs/<phase>.log. A phase that
 * fails (or whose brokers don't come up) is named in the summary at the end and the exit code
 * is 1; the micro and logger phases then leave the previous results file alone.
 */
import { $ } from 'bun';
import { closeSync, openSync } from 'node:fs';
import { median } from './http/harness';
import { waitIdle } from './http/idle';

const DIR = import.meta.dir;
const RUNS = process.env.RUNS ?? '3';
const LOGS = `${DIR}/logs`;
const phases = ['core', 'features', 'graphql', 'ws', 'logger', 'micro'];
const only = process.argv[2]?.split(',') ?? phases;

await $`mkdir -p ${LOGS}`;
/** Phases (or parts of one) that failed, with why. */
const failures: Array<{ phase: string; reason: string }> = [];

/** The shell's env without what would redirect, narrow or switch a phase: each writes its own full file. */
const {
  RESULTS: _results,
  BENCH_ONLY: _only,
  SCENARIOS: _scenarios,
  SUITE: _suite,
  ...inherited
} = process.env;

/** Runs a bench script with its output in the phase's log; true when it exited cleanly. */
async function run(phase: string, cmd: string[], env: Record<string, string> = {}) {
  await waitIdle(phase);
  const log = openSync(`${LOGS}/${phase}.log`, 'w');
  const proc = Bun.spawn(cmd, {
    cwd: DIR,
    env: { ...inherited, RUNS, ...env },
    stdout: log,
    stderr: log,
  });
  const code = await proc.exited;

  closeSync(log);
  console.log(
    `${new Date().toISOString()} ${phase}: ${code === 0 ? 'done' : `exited ${code}, see logs/${phase}.log`}`,
  );

  if (code !== 0) failures.push({ phase, reason: `exited ${code}, see logs/${phase}.log` });

  return code === 0;
}

/** bench/logger.ts prints `label  N lines/s` and `label  N ns/call`; three runs, medians. */
async function logger() {
  const runs: Array<Record<string, number>> = [];

  for (let i = 1; i <= Number(RUNS); i++) {
    if (!(await run(`logger-${i}`, ['bun', 'logger.ts']))) continue;

    const text = await Bun.file(`${LOGS}/logger-${i}.log`).text();
    const values: Record<string, number> = {};

    for (const m of text.matchAll(/^(.+?)\s+([\d.,]+) (lines\/s|ns\/call)/gm))
      values[`${m[1]!.trim()} (${m[3]})`] = Number(m[2]!.replaceAll(',', ''));

    runs.push(values);
  }

  const rows = Object.keys(runs[0] ?? {}).map((label) => ({
    label,
    value: median(runs.map((r) => r[label]!).filter((v) => v !== undefined)),
    runs: runs.map((r) => r[label]),
  }));
  // Fewer runs than asked for never overwrite the full results.
  const partial = runs.length < Number(RUNS);

  await Bun.write(
    `${DIR}/results-logger${partial ? '.partial' : ''}.json`,
    JSON.stringify({ date: new Date().toISOString(), bun: Bun.version, rows }, null, 2),
  );
}

/** The variables `bun brokers.ts up` prints, one per broker the micro phase needs. */
const BROKER_ENV = [
  'BENCH_REDIS_URL',
  'BENCH_NATS_URL',
  'BENCH_RMQ_URL',
  'BENCH_MQTT_URL',
  'BENCH_KAFKA_BROKERS',
];

async function micro() {
  await waitIdle('micro');
  const up = await $`bun brokers.ts up`.cwd(DIR).nothrow().quiet();
  const env = Object.fromEntries(
    up
      .text()
      .split('\n')
      .filter((l) => l.startsWith('BENCH_'))
      .map((l) => l.split(/=(.*)/s).slice(0, 2) as [string, string]),
  );
  const missing = BROKER_ENV.filter((name) => !env[name]);

  try {
    // Without every broker the phase would measure TCP alone and overwrite the full results.
    if (up.exitCode !== 0 || missing.length > 0) {
      const stderr = up.stderr.toString().trim().split('\n');
      const why = stderr.find((l) => /error|didn't come up/i.test(l)) ?? stderr[0] ?? '';
      const reason = `brokers didn't come up (exit ${up.exitCode}${missing.length > 0 ? `; missing ${missing.join(', ')}` : ''}): ${why.trim()}`;

      console.error(`${new Date().toISOString()} micro: FAILED: ${reason}`);
      failures.push({ phase: 'micro', reason });

      return;
    }

    await run('micro', ['bun', 'microservices.ts'], { ...env, BENCH_ROUNDS: RUNS });
    await run('micro-nest', ['bun', 'microservices-nest.ts'], { ...env, BENCH_ROUNDS: RUNS });
  } finally {
    await $`bun brokers.ts down`.cwd(DIR).nothrow().quiet();
  }
}

const versions = {
  date: new Date().toISOString(),
  bun: Bun.version,
  node: (await $`node --version`.nothrow().text()).trim(),
  oha: (await $`oha --version`.nothrow().text()).trim(),
  os: (await $`sw_vers -productVersion`.nothrow().text()).trim() || process.platform,
  cpu: (await $`sysctl -n machdep.cpu.brand_string`.nothrow().text()).trim(),
  packages: Object.fromEntries(
    await Promise.all(
      [
        '@nestjs/core',
        'fastify',
        'express',
        'hono',
        'elysia',
        'pino',
        'graphql',
        '@apollo/server',
        'mercurius',
        'graphql-yoga',
      ].map(async (p) => [
        p,
        ((await Bun.file(`${DIR}/node_modules/${p}/package.json`).json()) as { version: string })
          .version,
      ]),
    ),
  ),
};

await Bun.write(`${DIR}/results-versions.json`, JSON.stringify(versions, null, 2));

for (const phase of only) {
  if (phase === 'core') await run('core', ['bun', 'run.ts']);
  else if (phase === 'features') await run('features', ['bun', 'run.ts'], { SUITE: 'features' });
  else if (phase === 'graphql') await run('graphql', ['bun', 'graphql.ts']);
  else if (phase === 'ws') await run('ws', ['bun', 'ws.ts']);
  else if (phase === 'logger') await logger();
  else if (phase === 'micro') await micro();
  else {
    console.log(`unknown phase '${phase}' (${phases.join(', ')})`);
    failures.push({ phase, reason: 'unknown phase' });
  }
}

console.log(
  failures.length === 0
    ? `\nall ${only.length} phase(s) done`
    : `\n${failures.length} failure(s):\n${failures.map((f) => `  ${f.phase}: ${f.reason}`).join('\n')}`,
);
process.exit(failures.length > 0 ? 1 : 0);
