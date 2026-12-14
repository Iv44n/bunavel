import { afterAll, beforeAll, expect, test } from 'bun:test';
import { cp, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Runs the real thing: `bun --hot` on a copy of src/ in a temp folder, then edits the copy's
// version.ts. The copy links the repository's node_modules so `bunavel` still resolves.
const sampleDir = join(import.meta.dir, '..');
const nodeModules = join(sampleDir, '..', '..', 'node_modules');
let dir: string;
let proc: Bun.Subprocess<'ignore', 'pipe', 'inherit'>;
let base: URL;

type Status = { version: string; boots: number; visits: Record<string, number> };

const getStatus = async () => (await fetch(base)).json() as Promise<Status>;

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 10_000;

  while (Date.now() < deadline) {
    const value = await read().catch(() => undefined);

    if (value !== undefined && ok(value)) return value;

    await Bun.sleep(100);
  }

  throw new Error('timed out waiting for the hot server');
}

/** Reads the app's stdout until its first `boot #1 (...) on <url>` line. */
async function readUrl(stdout: ReadableStream<Uint8Array>): Promise<URL> {
  const decoder = new TextDecoder();
  let text = '';

  for await (const chunk of stdout) {
    text += decoder.decode(chunk, { stream: true });

    const match = /boot #1 \(v1\) on (\S+)/.exec(text);

    if (match?.[1]) return new URL(match[1]);
  }

  throw new Error(`the app exited before listening:\n${text}`);
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sample-09-hot-'));
  await cp(join(sampleDir, 'src'), join(dir, 'src'), { recursive: true });
  await symlink(nodeModules, join(dir, 'node_modules'), 'dir');

  // PORT=0: the OS picks a free port, and --hot keeps that same port across reloads.
  proc = Bun.spawn([process.execPath, '--hot', '--no-clear-screen', join(dir, 'src', 'main.ts')], {
    env: { ...process.env, PORT: '0' },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  base = await readUrl(proc.stdout);
});

afterAll(async () => {
  proc.kill();
  await proc.exited;
  await rm(dir, { recursive: true, force: true });
});

test('a saved change reloads the code and keeps the hot state', async () => {
  await waitFor(getStatus, (status) => status.boots === 1);
  await fetch(new URL('/visits/home', base), { method: 'POST' });
  await fetch(new URL('/visits/home', base), { method: 'POST' });

  await Bun.write(join(dir, 'src', 'version.ts'), "export const VERSION = 'v2';\n");

  const after = await waitFor(getStatus, (status) => status.version === 'v2');

  expect(after).toMatchObject({ version: 'v2', boots: 2, visits: { home: 2 } });
}, 20_000);

test('SIGINT closes the current app and exits cleanly', async () => {
  proc.kill('SIGINT');

  expect(await proc.exited).toBe(0);
}, 10_000);
