// `bunavel build --aot` end to end: builds test/fixtures/aot/main.ts to machine code with the real
// bin, runs the executable from another folder and requests it. Runs only with a Bun that has the
// ahead-of-time compiler (experimental, canary-only for now). TEST_BUN_AOT=/path/to/bun points it
// at one: the CLI runs under that Bun, as `bun-canary bunavel build --aot` would.
import { afterAll, describe, expect, test } from 'bun:test';
import { copyFileSync, existsSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AOT_MIN_BUN, bunSupportsAot } from '../packages/cli/src/utils/aot';
import { BIN, freePort, killAll, launch, REPO, sh, tempDir } from './fixtures/cli-harness';

const bun = process.env.TEST_BUN_AOT || process.execPath;
const supported = bunSupportsAot(bun);

if (!supported) {
  console.warn(
    `skipping test/cli-aot-build.test.ts: ${bun} has no ahead-of-time compiler ` +
      `(needs Bun ${AOT_MIN_BUN} or later; set TEST_BUN_AOT to a canary build)`,
  );
}

const fixture = join(import.meta.dir, 'fixtures', 'aot');
const { dir: out, cleanup } = tempDir('bunavel-aot-build-');

afterAll(() => {
  killAll();
  cleanup();
});

const build = (args: string[]) =>
  sh([bun, BIN, 'build', '-c', join(fixture, 'bunavel.json'), ...args], fixture);

async function serves(bin: string) {
  const port = freePort();
  // cwd elsewhere: the executable must not need the source tree next to it.
  const server = await launch([bin], out, { PORT: String(port) }, /LISTENING (\S+)/);

  try {
    const hello = await fetch(`${server.url}/api/hello/ada`);

    expect(await hello.json()).toEqual({ message: 'Hello, ada', standalone: true });
    const post = (body: unknown) =>
      fetch(`${server.url}/api/double`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    expect(await (await post({ n: 21 })).json()).toEqual({ n: 42 });
    expect((await post({ n: 'x' })).status).toBe(400);
    const denied = await fetch(`${server.url}/api/hello/a`, { headers: { 'x-deny': '1' } });

    expect(denied.status).toBe(403);

    const ws = new WebSocket(`${server.url.replace('http', 'ws')}/ws`);

    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });
    const reply = new Promise((r) => (ws.onmessage = (e) => r(JSON.parse(String(e.data)))));

    ws.send(JSON.stringify({ event: 'echo', data: { a: 1 } }));
    expect(await reply).toEqual({ event: 'echo', data: { a: 1 } });
    ws.close();
  } finally {
    await server.stop();
  }
}

describe.skipIf(!supported)('bunavel build --aot', () => {
  test('an AOT executable serves routes, a guard, validation and a gateway', async () => {
    const dir = join(out, 'plain');
    const printed = await build(['--aot', '--outdir', dir]);

    expect(printed).toContain('Built aot (AOT executable)');
    await serves(join(dir, 'aot'));
  }, 120_000);

  test('--trim and --explain: a smaller executable that still serves, and the report', async () => {
    const dir = join(out, 'trimmed');
    const printed = await build(['--aot', '--trim', '--explain', '--outdir', dir]);

    expect(printed).toContain('Built aot (AOT executable)');
    expect(printed).toContain('explain (text):');
    expect(printed).toContain('property accesses in your code run at full speed');
    expect(printed).toContain('trimmed');
    await serves(join(dir, 'aot'));
  }, 120_000);

  test('--explain=json: only the report on stdout, and no package.json "compile" script runs', async () => {
    const dir = join(out, 'json-project');
    const { mkdirSync } = await import('node:fs');

    mkdirSync(dir, { recursive: true });
    copyFileSync(join(fixture, 'main.ts'), join(dir, 'main.ts'));
    copyFileSync(join(fixture, 'bunavel.json'), join(dir, 'bunavel.json'));
    symlinkSync(join(REPO, 'node_modules'), join(dir, 'node_modules'));
    // `bun compile` would run this script instead of compiling (and recurse through the CLI).
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'json-project', scripts: { compile: 'echo ran > script-ran' } }),
    );
    const proc = Bun.spawn([bun, BIN, 'build', '--aot', '--explain=json', '--outdir', 'bin'], {
      cwd: dir,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    expect(code, stderr).toBe(0);
    expect(stderr).toContain('Built json-project (AOT executable)');
    const lines = stdout.trim().split('\n');

    expect(lines.length).toBeGreaterThan(0);

    for (const line of lines)
      expect((JSON.parse(line) as { app?: string }).app).toBe('json-project');

    expect(existsSync(join(dir, 'script-ran'))).toBe(false);
  }, 120_000);
});
