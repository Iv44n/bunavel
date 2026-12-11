// Logger throughput: bunavel's JSON logger against pino (when it can be imported) and
// console.log, all writing to /dev/null, plus the cost of a call below the level.
//
//   bun bench/logger.ts                       # pino from bench/node_modules, if installed
//   PINO=/abs/path/to/pino bun bench/logger.ts
import { Logger } from 'bunavel/logger';

const N = Number(process.env.N ?? 500_000);
const fields = { userId: 42, route: '/users/:id', ok: true };
const nested = { user: { id: 42, roles: ['admin'] }, route: '/users/:id' };

async function time(label: string, run: () => void | Promise<void>): Promise<number> {
  const start = Bun.nanoseconds();

  await run();
  const ms = (Bun.nanoseconds() - start) / 1e6;
  const perSec = Math.round(N / (ms / 1000));

  console.error(
    `${label.padEnd(44)} ${perSec.toLocaleString().padStart(12)} lines/s  (${ms.toFixed(0)} ms)`,
  );

  return perSec;
}

/** ns per call of `fn` over N * 20 calls. */
function perCall(label: string, fn: (i: number) => void): number {
  const n = N * 20;
  const start = Bun.nanoseconds();

  for (let i = 0; i < n; i++) fn(i);

  const ns = (Bun.nanoseconds() - start) / n;

  console.error(`${label.padEnd(44)} ${ns.toFixed(2).padStart(12)} ns/call`);

  return ns;
}

const nul = { path: '/dev/null' };
const ours = Logger.create({ format: 'json', destination: nul, base: { pid: process.pid } });
const oursPlain = Logger.create({ format: 'json', destination: nul, redact: false });
const child = ours.child({ service: 'orders', region: 'eu-west-1', shard: 3 });
const disabled = Logger.create({ format: 'json', level: 'warn', destination: nul });

type PinoLike = {
  info(obj: object, msg: string): void;
  debug(obj: object, msg: string): void;
  flush?(cb?: () => void): void;
};
let pino: PinoLike | undefined;
let pinoDisabled: PinoLike | undefined;

try {
  const mod = (await import(process.env.PINO ?? 'pino')) as {
    default: (...a: unknown[]) => PinoLike & { destination?: unknown };
  } & Record<string, unknown>;
  const make = mod.default as unknown as ((o: object, d: unknown) => PinoLike) & {
    destination(o: object): unknown;
  };

  pino = make({}, make.destination({ dest: '/dev/null', sync: false }));
  pinoDisabled = make({ level: 'warn' }, make.destination({ dest: '/dev/null', sync: false }));
} catch {
  console.error('(pino not found: set PINO=/path/to/pino to compare)');
}

let sinkhole: unknown;

for (let round = 0; round < 2; round++) {
  console.error(round === 0 ? '-- warm-up --' : '-- measured --');
  await time('bunavel json (redaction on)', async () => {
    for (let i = 0; i < N; i++) ours.info('request handled', fields);

    await ours.flush();
  });
  await time('bunavel json (redaction off)', async () => {
    for (let i = 0; i < N; i++) oursPlain.info('request handled', fields);

    await oursPlain.flush();
  });
  await time('bunavel json, child bindings', async () => {
    for (let i = 0; i < N; i++) child.info('request handled', fields);

    await child.flush();
  });
  await time('bunavel json, nested object field', async () => {
    for (let i = 0; i < N; i++) ours.info('request handled', nested);

    await ours.flush();
  });

  if (pino) {
    await time(`pino json`, () => {
      for (let i = 0; i < N; i++) pino!.info(fields, 'request handled');
    });
  }

  const saved = console.log;
  const sink = Bun.file('/dev/null').writer();

  console.log = (line: string) => void sink.write(`${line}\n`);
  await time('JSON.stringify + FileSink (floor)', () => {
    for (let i = 0; i < N; i++)
      console.log(
        JSON.stringify({ time: Date.now(), level: 'info', msg: 'request handled', ...fields }),
      );
  });
  console.log = saved;
  sink.end();
  // A disabled call with a fresh fields object, against allocating that object alone.
  const alloc = perCall('allocation-only baseline', (i) => {
    sinkhole = { userId: i };
  });
  const off = perCall('bunavel disabled level', (i) =>
    disabled.debug('not written', { userId: i }),
  );

  console.error(
    `${'  over the baseline'.padEnd(44)} ${(off - alloc).toFixed(2).padStart(12)} ns/call`,
  );

  if (pinoDisabled)
    perCall('pino disabled level', (i) => pinoDisabled!.debug({ userId: i }, 'not written'));

  console.error(
    `dropped: ${ours.stats.dropped + oursPlain.stats.dropped} (written ${ours.stats.written + oursPlain.stats.written})`,
  );
}

void sinkhole;
