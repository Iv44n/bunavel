import { loadavg } from 'node:os';

/** Waiting for an idle, awake machine before (and around) every measurement. */
const LOAD_MAX = Number(process.env.LOAD_MAX ?? 2);
const IDLE_WAIT_MS = Number(process.env.IDLE_WAIT_MS ?? 1_800_000);
const CPU_MAX = Number(process.env.CPU_MAX ?? 100);

/** Waits (up to IDLE_WAIT_MS, default 30 minutes) for the 1-minute load average to drop under LOAD_MAX. */
export async function waitIdle(label: string) {
  const start = Date.now();
  let told = false;

  while (loadavg()[0]! > LOAD_MAX && Date.now() - start < IDLE_WAIT_MS) {
    if (!told)
      console.log(`  (load ${loadavg()[0]!.toFixed(2)} > ${LOAD_MAX}, waiting before ${label})`);

    told = true;
    await Bun.sleep(5000);
  }

  if (loadavg()[0]! > LOAD_MAX) console.log(`  (load still ${loadavg()[0]!.toFixed(2)}, going on)`);

  await quiet(label);
}

let psWarned = false;

/**
 * CPU % of every process right now (ps's short decaying average), the bench's own included;
 * 0 (unknown, so nothing waits) when `ps` fails, with one warning.
 */
async function cpuNow() {
  // LC_ALL=C: a comma-decimal locale prints `12,3`, which Number() can't read.
  const ps = await Bun.$`ps -A -o pcpu=`
    .env({ ...process.env, LC_ALL: 'C' })
    .quiet()
    .nothrow();

  if (ps.exitCode !== 0) {
    if (!psWarned) console.warn(`  (ps failed (exit ${ps.exitCode}); not waiting for a quiet CPU)`);

    psWarned = true;

    return 0;
  }

  return ps
    .text()
    .split('\n')
    .reduce((sum, v) => sum + (Number(v) || 0), 0);
}

/**
 * Waits until other processes use less than CPU_MAX % (one core by default). Unlike the load
 * average, which lags by a minute, this sees a busy machine at once, so it runs before every
 * server process, between the bench's own runs.
 */
export async function quiet(label: string) {
  const start = Date.now();
  let told = false;

  for (
    let cpu = await cpuNow();
    cpu > CPU_MAX && Date.now() - start < IDLE_WAIT_MS;
    cpu = await cpuNow()
  ) {
    if (!told)
      console.log(`  (CPU in use ${cpu.toFixed(0)}% > ${CPU_MAX}%, waiting before ${label})`);

    told = true;
    await Bun.sleep(3000);
  }

  if (told && Date.now() - start >= IDLE_WAIT_MS)
    console.log(`  (CPU still busy after ${IDLE_WAIT_MS / 1000}s; going on with ${label})`);
}

/** The last wake from sleep (macOS `kern.waketime`; empty elsewhere). */
const wakeTime = () => Bun.$`sysctl -n kern.waketime`.quiet().nothrow().text();

/**
 * Runs `fn`, again (up to 3 times) when the machine slept during it, as macOS's last wake
 * time tells: a rate measured across a sleep is meaningless.
 */
export async function awake<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const before = await wakeTime();
    const result = await fn();

    if ((await wakeTime()) === before) return result;

    if (attempt === 3) {
      console.log(
        '  (the machine slept during all 3 attempts; keeping the last, which may be low)',
      );

      return result;
    }

    console.log('  (the machine slept during a run; measuring again)');
    await quiet('a repeat');
  }
}
