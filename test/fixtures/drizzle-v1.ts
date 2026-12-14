/*
 * Runs the Drizzle suites against drizzle-orm v1: copies the workspace (no node_modules) to a
 * temp dir, points every drizzle-orm dependency at v1, installs, and runs
 * test/drizzle*.test.ts there with this process's env (TEST_PG_URL, TEST_MYSQL_URL...).
 * Exits with the suites' code. test/drizzle-v1.test.ts runs it when TEST_DRIZZLE_V1=1.
 *
 *   DRIZZLE_V1_VERSION=rc bun test/fixtures/drizzle-v1.ts   # default: the `rc` tag
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '../..');
const version = process.env.DRIZZLE_V1_VERSION ?? 'rc';
const dir = mkdtempSync(join(tmpdir(), 'bunavel-drizzle-v1-'));
const SUITES = [
  'test/drizzle.test.ts',
  'test/drizzle-host.test.ts',
  'test/drizzle-frames.test.ts',
  'test/drizzle-postgres.test.ts',
  'test/drizzle-mysql.test.ts',
  'test/drizzle-json.test.ts',
  'test/drizzle-json-upstream.test.ts',
];

function copy(path: string) {
  cpSync(join(root, path), join(dir, path), {
    recursive: true,
    filter: (src) => basename(src) !== 'node_modules',
  });
}

function setDrizzle(path: string) {
  const file = join(dir, path);
  const pkg = JSON.parse(readFileSync(file, 'utf8')) as { devDependencies: Record<string, string> };

  pkg.devDependencies['drizzle-orm'] = version;
  writeFileSync(file, JSON.stringify(pkg, null, 2));
}

let child: Bun.Subprocess | undefined;

/** Runs `cmd` in the temp dir; killed after `timeout` ms (a hung install or suite). */
async function sh(
  cmd: string[],
  timeout: number,
  env: Record<string, string | undefined> = {},
): Promise<number> {
  child = Bun.spawn(cmd, {
    cwd: dir,
    env: { ...process.env, ...env },
    stdout: 'inherit',
    stderr: 'inherit',
    timeout,
    killSignal: 'SIGKILL',
  });
  const code = await child.exited;

  if (child.signalCode)
    console.error(`${cmd.join(' ')}: killed by ${child.signalCode} (timeout ${timeout}ms)`);

  child = undefined;

  return code;
}

function cleanup() {
  if (!process.env.KEEP_DRIZZLE_V1_DIR) rmSync(dir, { recursive: true, force: true });
}

// Interrupted: stop the child and remove the temp dir.
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    child?.kill('SIGKILL');
    cleanup();
    process.exit(130);
  });

let code = 1;

try {
  for (const p of [
    'package.json',
    'bun.lock',
    'tsconfig.json',
    'packages',
    'test/fixtures/drizzle-version.ts',
    'test/fixtures/drizzle-json.ts',
    ...SUITES,
  ])
    copy(p);

  setDrizzle('package.json');
  setDrizzle('packages/drizzle/package.json');
  code = await sh(['bun', 'install'], 180_000);

  if (code === 0) {
    const installed = JSON.parse(
      readFileSync(join(dir, 'node_modules/drizzle-orm/package.json'), 'utf8'),
    ) as { version: string };

    console.log(`drizzle-orm ${installed.version} in ${dir}`);
    code = await sh(['bun', 'test', ...SUITES], 240_000, { EXPECT_DRIZZLE_V1: '1' });
  }
} finally {
  cleanup();
}

process.exit(code);
