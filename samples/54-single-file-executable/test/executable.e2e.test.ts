import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Builds the app with `bun run build` (`bunavel build --compile --bytecode`) into a temp folder,
// runs the binary from there on a free port, and requests it. Nothing is written to the sample.
const root = join(import.meta.dir, '..');
const out = mkdtempSync(join(tmpdir(), 'sample-54-'));
const bin = join(
  out,
  process.platform === 'win32' ? '54-single-file-executable.exe' : '54-single-file-executable',
);
let proc: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
let base: URL;

/** Reads the binary's stdout until it prints the URL it listens on. */
async function listeningUrl(child: NonNullable<typeof proc>): Promise<URL> {
  const decoder = new TextDecoder();
  let text = '';

  for await (const chunk of child.stdout) {
    text += decoder.decode(chunk);

    const match = text.match(/Quotes API on (\S+)/);

    if (match) return new URL(match[1]!);
  }

  throw new Error(`exited before listening: ${text}${await new Response(child.stderr).text()}`);
}

beforeAll(async () => {
  const build = Bun.spawnSync([process.execPath, 'run', 'build', '--outdir', out], {
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  expect(build.exitCode, build.stderr.toString()).toBe(0);

  // cwd elsewhere, so the binary can't lean on the source tree; PORT=0 picks a free port.
  proc = Bun.spawn([bin], {
    cwd: out,
    env: { ...process.env, PORT: '0' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  base = await listeningUrl(proc);
}, 60_000);

afterAll(async () => {
  proc?.kill('SIGTERM');
  await proc?.exited;
  rmSync(out, { recursive: true, force: true });
});

test('the binary knows it is a standalone executable', async () => {
  const info = await (await fetch(new URL('/info', base))).json();

  expect(info).toEqual({ app: 'quotes', standalone: true, bun: Bun.version });
});

test('routes, validation and DI work in the binary', async () => {
  const created = await fetch(new URL('/quotes', base), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Ship it.', author: 'Ada' }),
  });

  expect(created.status).toBe(201);
  expect(await created.json()).toEqual({ id: 3, text: 'Ship it.', author: 'Ada' });
  expect((await fetch(new URL('/quotes/9', base))).status).toBe(404);

  const invalid = await fetch(new URL('/quotes', base), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"text":""}',
  });

  expect(invalid.status).toBe(400);
});

test('SIGTERM shuts it down cleanly', async () => {
  proc!.kill('SIGTERM');
  expect(await proc!.exited).toBe(0);
});
